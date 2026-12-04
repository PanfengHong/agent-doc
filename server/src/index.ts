/**
 * agent-doc collab server
 *
 * 一个最小但完整的 Yjs WebSocket 房间服务：
 *   - 按 room 名（URL path）维护独立 Y.Doc
 *   - 新连接先进 sync step1 / step2 握手，补齐历史增量
 *   - 之后收到的 update 直接广播给房间内其他连接
 *   - awareness 通道独立转发（光标、在线状态）
 *   - 增量落盘（防抖 400ms），冷启动时从磁盘还原
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { WebSocketServer, WebSocket, type RawData } from 'ws'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import {
  login as accountLogin,
  logout as accountLogout,
  readStore,
  register as accountRegister,
  updateProfile as accountUpdateProfile,
  userByToken,
  writeStore,
  type User,
} from './accounts'

const PORT = Number(process.env.PORT ?? 1234)
const DATA_DIR = resolve(process.cwd(), 'data')
const SAVE_DEBOUNCE_MS = 400
/**
 * 心跳间隔。浏览器标签被强杀、笔记本合盖、网络中途断开时，TCP 不会发 FIN，
 * 服务端就永远等不到 close 事件，房间里会一直挂着这个人的光标。
 * 靠 ping/pong 主动探测，两轮没有回应即判定死亡并 terminate。
 */
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 20000)

/** 协议消息类型，必须与客户端 y-websocket 保持一致 */
const MSG_SYNC = 0
const MSG_AWARENESS = 1

interface Room {
  name: string
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  /** 连接 -> 该连接贡献的 awareness clientID 集合 */
  conns: Map<WebSocket, Set<number>>
  saveTimer: ReturnType<typeof setTimeout> | null
}

const rooms = new Map<string, Room>()

/* ---------------- 文档管理：账号、文件夹、归属 ---------------- */

interface Folder {
  id: string
  name: string
  parentId: string | null
  ownerId: string
  createdAt: number
}

const FOLDERS_FILE = join(DATA_DIR, 'folders.json')
const MANAGE_ORIGIN = 'doc-manage'
let folders = readStore<Folder[]>(FOLDERS_FILE, [])

function saveFolders() {
  writeStore(FOLDERS_FILE, folders)
}

/**
 * 手动排序：每个「用户 + 文件夹」保存一份文档 id 序列。
 * 存在服务端而不是 Y.Doc meta 里，是为了不改文档内容、也不按人同步顺序；
 * 没拖过的文件夹没有记录，列表继续按最近编辑排。
 */
const ORDERS_FILE = join(DATA_DIR, 'orders.json')
let docOrders = readStore<Record<string, string[]>>(ORDERS_FILE, {})

function saveOrders() {
  writeStore(ORDERS_FILE, docOrders)
}

function orderKey(ownerId: string, folderId: string | null) {
  return `${ownerId}:${folderId ?? 'root'}`
}

function currentUser(req: IncomingMessage): User | null {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return null
  return userByToken(header.slice(7).trim())
}

function requireUser(req: IncomingMessage, res: ServerResponse): User | null {
  const user = currentUser(req)
  if (!user) sendJson(res, 401, { error: 'unauthorized' })
  return user
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function checkFolderOwner(id: string | null, user: User): Folder | null {
  if (id === null) return null
  const folder = folders.find((f) => f.id === id && f.ownerId === user.id)
  if (!folder) throw new Error('文件夹不存在')
  return folder
}

function descendantIds(id: string): string[] {
  const result: string[] = []
  const walk = (parent: string) => {
    for (const folder of folders) {
      if (folder.parentId === parent) {
        result.push(folder.id)
        walk(folder.id)
      }
    }
  }
  walk(id)
  return result
}

/**
 * 彻底删除的墓碑：防止「垂死」的客户端把房间复活。
 * purge 要求房间 0 连接，但连接刚断开的浏览器可能还在重连
 * （进程未完全退出、标签页正在关闭），一旦重连成功，getRoom 会
 * 凭空造出一个空文档并把幽灵条目写回列表。删除后的短时间内
 * 拒绝这些重连，等重连方彻底消停。
 */
const tombstones = new Map<string, number>()
const TOMBSTONE_MS = 30_000

function isTombstoned(name: string) {
  const at = tombstones.get(name)
  if (at === undefined) return false
  if (Date.now() - at > TOMBSTONE_MS) {
    tombstones.delete(name)
    return false
  }
  return true
}

mkdirSync(DATA_DIR, { recursive: true })

function roomFile(name: string) {
  return join(DATA_DIR, `${encodeURIComponent(name)}.bin`)
}

function send(conn: WebSocket, message: Uint8Array) {
  if (conn.readyState !== WebSocket.OPEN) return
  conn.send(message, (err) => {
    if (err) conn.close()
  })
}

function broadcast(room: Room, message: Uint8Array, origin: WebSocket | null) {
  for (const conn of room.conns.keys()) {
    if (conn !== origin) send(conn, message)
  }
}

/** 防抖落盘：把当前 Y.Doc 全量编码成一份快照 */
function scheduleSave(room: Room) {
  if (room.saveTimer) clearTimeout(room.saveTimer)
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null
    const update = Y.encodeStateAsUpdate(room.doc)
    writeFileSync(roomFile(room.name), Buffer.from(update))
    console.log(
      `[persist] ${room.name} snapshot=${(update.byteLength / 1024).toFixed(1)}KB`,
    )
  }, SAVE_DEBOUNCE_MS)
}

function createRoom(name: string): Room {
  const doc = new Y.Doc()

  // 冷启动：磁盘上有快照就恢复到内存
  const file = roomFile(name)
  if (existsSync(file)) {
    const buf = readFileSync(file)
    if (buf.byteLength > 0) {
      Y.applyUpdate(doc, new Uint8Array(buf))
      console.log(`[load] ${name} from disk ${(buf.byteLength / 1024).toFixed(1)}KB`)
    }
  }

  const awareness = new awarenessProtocol.Awareness(doc)
  // 服务端不参与协作，不暴露自己的 awareness 状态
  awareness.setLocalState(null)

  const room: Room = { name, doc, awareness, conns: new Map(), saveTimer: null }

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    syncProtocol.writeUpdate(encoder, update)
    broadcast(room, encoding.toUint8Array(encoder), origin as WebSocket | null)
    scheduleSave(room)
  })

  awareness.on(
    'update',
    (
      changes: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      const changed = changes.added.concat(changes.updated, changes.removed)

      // 记录每条连接引入了哪些 clientID，断线时才能精确清理
      const tracked = room.conns.get(origin as WebSocket)
      if (tracked) {
        for (const id of changes.added) tracked.add(id)
        for (const id of changes.removed) tracked.delete(id)
      }

      if (changed.length === 0) return
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MSG_AWARENESS)
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(awareness, changed),
      )
      broadcast(room, encoding.toUint8Array(encoder), origin as WebSocket | null)
    },
  )

  // 老文档迁移放在监听之后：搬数据产生的 update 也会落盘
  migrateStageDoc(doc)

  return room
}

type StageNodeData = { text: string; parent: string | null; order: number }

/**
 * 阶段图早期叫「时间轴」：docType 存的是 'timeline'，内容放在 'timeline' 这个 Y.Map 里。
 * 房间从磁盘载入时顺手改名（类型键 + 内容键），只跑一次，之后随快照落盘。
 */
function migrateStageDoc(doc: Y.Doc) {
  const meta = doc.getMap<string | number>('meta')
  if (meta.get('docType') !== 'timeline') return

  doc.transact(() => {
    const from = doc.getMap<StageNodeData>('timeline')
    const to = doc.getMap<StageNodeData>('stage')
    if (to.size === 0) {
      const entries = [...from.entries()]
      for (const [id, node] of entries) to.set(id, node)
      for (const [id] of entries) from.delete(id)
    }
    meta.set('docType', 'stage')
  }, MANAGE_ORIGIN)
}

function getRoom(name: string): Room {
  let room = rooms.get(name)
  if (!room) {
    room = createRoom(name)
    rooms.set(name, room)
  }
  return room
}

function toUint8Array(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data as Buffer[]))
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

function handleMessage(room: Room, conn: WebSocket, data: RawData) {
  const decoder = decoding.createDecoder(toUint8Array(data))
  const messageType = decoding.readVarUint(decoder)

  if (messageType === MSG_SYNC) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    // 读取并应用对方的 update，必要时把 sync step2 写回 encoder
    syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn)
    // 长度 > 1 才说明有内容要回（只剩类型字节时无需回复）
    if (encoding.length(encoder) > 1) send(conn, encoding.toUint8Array(encoder))
    return
  }

  if (messageType === MSG_AWARENESS) {
    awarenessProtocol.applyAwarenessUpdate(
      room.awareness,
      decoding.readVarUint8Array(decoder),
      conn,
    )
  }
}

/** 写文档 meta 时用的 origin 标记：便于和用户编辑区分，也方便排查 */
const TRASH_ORIGIN = 'doc-trash'

type DocScope = 'active' | 'trash'

function docSummary(room: Room) {
  const meta = room.doc.getMap<string | number>('meta')
  return {
    id: room.name,
    title: (meta.get('title') as string) ?? '',
    // 老文档没有这个字段，按富文本文档处理
    docType: (meta.get('docType') as string) ?? 'doc',
    // 归属与文件夹：老文档没有这两个字段，视为所有人的「根目录文档」
    ownerId: (meta.get('ownerId') as string) ?? null,
    folderId: (meta.get('folderId') as string) ?? null,
    createdAt: (meta.get('createdAt') as number) ?? null,
    updatedAt: (meta.get('updatedAt') as number) ?? null,
    // 软删除标记跟着 Y.Doc 走：随快照落盘，也会实时广播给正在编辑的人
    deletedAt: (meta.get('deletedAt') as number) ?? null,
    deletedBy: (meta.get('deletedBy') as string) ?? '',
    clients: room.conns.size,
  }
}

/**
 * 文档列表：侧栏「我的空间」与「回收站」的数据源。
 * 文件名即房间名（encodeURIComponent 编码），读每篇文档 Y.Doc 的 meta。
 * 内存里已有的房间直接读（比磁盘快照新），其余从快照加载。
 */
function listDocs(scope: DocScope, user: User | null, folderId?: string | null) {
  const names = new Set<string>()
  for (const file of readdirSync(DATA_DIR)) {
    if (file.endsWith('.bin')) names.add(decodeURIComponent(file.slice(0, -4)))
  }
  // 内存房间只列「有活跃连接」「已落盘」或「已被认领进文件夹」的：
  // 文档刚认领时快照还在 400ms 防抖里，不列出来会导致它从文件夹里消失，
  // 甚至让「删除非空文件夹」误判成空文件夹。
  for (const [name, room] of rooms.entries()) {
    if (isTombstoned(name)) continue
    const meta = room.doc.getMap<string | number>('meta')
    const managed = meta.has('ownerId') || meta.has('folderId')
    if (room.conns.size > 0 || existsSync(roomFile(name)) || managed) names.add(name)
  }

  const docs = [...names]
    .map((name) => docSummary(getRoom(name)))
    .filter((d) => {
      if (scope === 'trash' ? d.deletedAt === null : d.deletedAt !== null) return false
      // 未登录的调用方（既有测试脚本）看全部；登录后只看自己的和老的无主文档
      if (user && d.ownerId !== null && d.ownerId !== user.id) return false
      if (folderId !== undefined && d.folderId !== folderId) return false
      return true
    })

  // 我的空间：最近编辑在前；回收站：最近删除在前；同分按 id 稳定排序
  docs.sort((a, b) => {
    const ta =
      scope === 'trash' ? a.deletedAt ?? 0 : a.updatedAt ?? a.createdAt ?? 0
    const tb =
      scope === 'trash' ? b.deletedAt ?? 0 : b.updatedAt ?? b.createdAt ?? 0
    if (tb !== ta) return tb - ta
    return a.id.localeCompare(b.id)
  })

  // 拖拽过顺序的文件夹按保存的序列展示；之后新建的（不在序列里）仍排在最前，
  // 免得刚建好的文档被埋到列表底部
  if (scope === 'active' && user && folderId !== undefined) {
    const saved = docOrders[orderKey(user.id, folderId ?? null)]
    if (saved?.length) {
      const pos = new Map(saved.map((id, index) => [id, index]))
      docs.sort((a, b) => {
        const pa = pos.has(a.id) ? pos.get(a.id)! : -1
        const pb = pos.has(b.id) ? pos.get(b.id)! : -1
        return pa - pb
      })
    }
  }

  return docs
}

/** 只在文档确实存在时返回房间，避免「查了个不存在的 id」就凭空造出空房间 */
function findDoc(name: string): Room | null {
  if (isTombstoned(name)) return null
  const existing = rooms.get(name)
  if (existing) return existing
  if (existsSync(roomFile(name))) return getRoom(name)
  return null
}

/** 软删除 / 恢复：都是改 meta，走事务让在线端立刻收到并落盘 */
function setDeleted(room: Room, at: number | null, by: string) {
  const meta = room.doc.getMap<string | number>('meta')
  room.doc.transact(() => {
    if (at === null) {
      meta.delete('deletedAt')
      meta.delete('deletedBy')
    } else {
      meta.set('deletedAt', at)
      meta.set('deletedBy', by)
    }
  }, TRASH_ORIGIN)
}

/**
 * 彻底删除：断开连接、清掉防抖落盘定时器、删快照、销毁内存房间。
 * 定时器必须先清——否则它会在文件删除之后把整篇文档再写回磁盘。
 */
function purgeDoc(room: Room) {
  if (room.saveTimer) {
    clearTimeout(room.saveTimer)
    room.saveTimer = null
  }
  for (const conn of [...room.conns.keys()]) conn.terminate()
  rooms.delete(room.name)
  tombstones.set(room.name, Date.now())
  try {
    if (existsSync(roomFile(room.name))) unlinkSync(roomFile(room.name))
  } catch (err) {
    console.error(`[purge] 删除快照失败 ${room.name}:`, err)
  }
  room.doc.destroy()
  console.log(`[purge] ${room.name}`)
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  if (status === 204) {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type, authorization',
    })
    res.end()
    return
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    // 开发期前端跑在 5173，跨源直接放开
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
  })
  res.end(JSON.stringify(body))
}

const DOC_PATH = /^\/api\/docs\/([^/]+?)(\/restore)?$/

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname

  // DELETE/POST 是跨源请求，浏览器会先发 OPTIONS 预检
  if (req.method === 'OPTIONS') return sendJson(res, 204, null)

  /* ---- 账号 ---- */
  if (path === '/api/auth/register' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      const { token, user } = accountRegister(
        String(body.username ?? ''),
        String(body.password ?? ''),
        String(body.displayName ?? ''),
      )
      return sendJson(res, 200, { token, user })
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : '注册失败' })
    }
  }

  if (path === '/api/auth/login' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      const { token, user } = accountLogin(
        String(body.username ?? ''),
        String(body.password ?? ''),
      )
      return sendJson(res, 200, { token, user })
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : '登录失败' })
    }
  }

  if (path === '/api/auth/logout' && req.method === 'POST') {
    const header = req.headers.authorization ?? ''
    accountLogout(header.startsWith('Bearer ') ? header.slice(7).trim() : '')
    return sendJson(res, 200, { ok: true })
  }

  if (path === '/api/auth/profile' && req.method === 'PATCH') {
    const user = requireUser(req, res)
    if (!user) return
    const body = await readBody(req)
    try {
      const next = accountUpdateProfile(user.id, String(body.displayName ?? ''))
      return sendJson(res, 200, { user: next })
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : '保存失败' })
    }
  }

  if (path === '/api/auth/me' && req.method === 'GET') {
    const user = currentUser(req)
    return user
      ? sendJson(res, 200, { user })
      : sendJson(res, 401, { error: 'unauthorized' })
  }

  /* ---- 文件夹 ---- */
  if (path === '/api/folders' && req.method === 'GET') {
    const user = requireUser(req, res)
    if (!user) return
    const list = folders
      .filter((f) => f.ownerId === user.id)
      .map((f) => ({ ...f, docCount: listDocs('active', user, f.id).length }))
    return sendJson(res, 200, list)
  }

  if (path === '/api/folders' && req.method === 'POST') {
    const user = requireUser(req, res)
    if (!user) return
    const body = await readBody(req)
    const name = String(body.name ?? '').trim()
    const parentId = body.parentId == null ? null : String(body.parentId)
    if (!name || name.length > 40) {
      return sendJson(res, 400, { error: '文件夹名称需为 1-40 个字' })
    }
    try {
      checkFolderOwner(parentId, user)
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : '父文件夹不存在' })
    }
    if (
      folders.some(
        (f) => f.ownerId === user.id && f.parentId === parentId && f.name === name,
      )
    ) {
      return sendJson(res, 409, { error: '同名文件夹已存在' })
    }
    const folder: Folder = {
      id: randomUUID(),
      name,
      parentId,
      ownerId: user.id,
      createdAt: Date.now(),
    }
    folders.push(folder)
    saveFolders()
    return sendJson(res, 200, { folder })
  }

  const folderMatch = /^\/api\/folders\/([^/]+)$/.exec(path)
  if (folderMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const user = requireUser(req, res)
    if (!user) return
    const id = decodeURIComponent(folderMatch[1])
    const folder = folders.find((f) => f.id === id && f.ownerId === user.id)
    if (!folder) return sendJson(res, 404, { error: '文件夹不存在' })

    if (req.method === 'DELETE') {
      const hasChildren = folders.some((f) => f.parentId === id)
      const hasDocs =
        listDocs('active', user).some((d) => d.folderId === id) ||
        listDocs('trash', user).some((d) => d.folderId === id)
      if (hasChildren || hasDocs) return sendJson(res, 409, { error: 'not-empty' })
      folders = folders.filter((f) => f.id !== id)
      saveFolders()
      return sendJson(res, 200, { ok: true, id })
    }

    const body = await readBody(req)
    if (typeof body.name === 'string') {
      const name = body.name.trim()
      if (!name || name.length > 40) {
        return sendJson(res, 400, { error: '文件夹名称需为 1-40 个字' })
      }
      if (
        folders.some(
          (f) =>
            f.ownerId === user.id &&
            f.parentId === folder.parentId &&
            f.name === name &&
            f.id !== id,
        )
      ) {
        return sendJson(res, 409, { error: '同名文件夹已存在' })
      }
      folder.name = name
    }
    if (body.parentId !== undefined) {
      const parentId = body.parentId == null ? null : String(body.parentId)
      if (parentId === id || (parentId !== null && descendantIds(id).includes(parentId))) {
        return sendJson(res, 400, { error: '不能把文件夹移入自己的子文件夹' })
      }
      try {
        checkFolderOwner(parentId, user)
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : '父文件夹不存在' })
      }
      folder.parentId = parentId
    }
    saveFolders()
    return sendJson(res, 200, { folder })
  }

  /* ---- 文档归属 / 移动 / 重命名 ---- */
  const actionMatch = /^\/api\/docs\/([^/]+?)\/(claim|move|rename)$/.exec(path)
  if (actionMatch && req.method === 'POST') {
    const user = requireUser(req, res)
    if (!user) return
    const id = decodeURIComponent(actionMatch[1])
    const action = actionMatch[2]
    const room = getRoom(id)
    const meta = room.doc.getMap<string | number | null>('meta')
    const ownerId = (meta.get('ownerId') as string | null) ?? null
    if (ownerId && ownerId !== user.id) return sendJson(res, 403, { error: '不是你的文档' })

    const body = await readBody(req)
    if (action === 'claim') {
      let folderId: string | null = null
      if (body.folderId != null) {
        try {
          folderId = checkFolderOwner(String(body.folderId), user)!.id
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : '文件夹不存在' })
        }
      }
      room.doc.transact(() => {
        meta.set('ownerId', user.id)
        meta.set('folderId', folderId)
      }, MANAGE_ORIGIN)
      return sendJson(res, 200, { ok: true, id, folderId })
    }

    if (action === 'move') {
      const folderId = body.folderId == null ? null : String(body.folderId)
      if (folderId !== null) {
        try {
          checkFolderOwner(folderId, user)
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : '文件夹不存在' })
        }
      }
      room.doc.transact(() => meta.set('folderId', folderId), MANAGE_ORIGIN)
      return sendJson(res, 200, { ok: true, id, folderId })
    }

    const title = String(body.title ?? '').trim()
    if (!title || title.length > 100) return sendJson(res, 400, { error: '标题需为 1-100 个字' })
    room.doc.transact(() => meta.set('title', title), MANAGE_ORIGIN)
    return sendJson(res, 200, { ok: true, id, title })
  }

  /* ---- 文档列表（保留无 token 的旧调用方式） ---- */
  if (path === '/api/docs' && req.method === 'GET') {
    const user = currentUser(req)
    const scope: DocScope = url.searchParams.get('trash') === '1' ? 'trash' : 'active'
    const folderParam = url.searchParams.get('folder')
    let folderId: string | null | undefined
    if (folderParam !== null) {
      if (!user) return sendJson(res, 401, { error: 'unauthorized' })
      folderId = folderParam === 'root' ? null : folderParam
      if (folderId !== null) {
        try {
          checkFolderOwner(folderId, user)
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : '文件夹不存在' })
        }
      }
    }
    return sendJson(res, 200, listDocs(scope, user, folderId))
  }

  /* ---- 拖拽排序：整份 id 序列覆盖保存（只保留确实属于该文件夹的文档） ---- */
  if (path === '/api/docs/reorder' && req.method === 'POST') {
    const user = requireUser(req, res)
    if (!user) return
    const body = await readBody(req)
    let folderId: string | null = null
    if (body.folderId != null) {
      try {
        folderId = checkFolderOwner(String(body.folderId), user)!.id
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : '文件夹不存在' })
      }
    }

    const raw = Array.isArray(body.ids) ? body.ids : []
    const valid = raw
      .map((id) => String(id))
      .filter((id) => {
        if (isTombstoned(id)) return false
        const room = findDoc(id)
        if (!room) return false
        const meta = room.doc.getMap<string | number>('meta')
        const owner = (meta.get('ownerId') as string) ?? null
        if (owner !== null && owner !== user.id) return false
        if (((meta.get('folderId') as string) ?? null) !== folderId) return false
        return meta.get('deletedAt') == null
      })

    const ids = [...new Set(valid)]
    docOrders[orderKey(user.id, folderId)] = ids
    saveOrders()
    return sendJson(res, 200, { ok: true, ids })
  }

  const match = DOC_PATH.exec(path)
  if (match) {
    const name = decodeURIComponent(match[1])
    const isRestore = Boolean(match[2])
    const room = findDoc(name)
    if (!room) return sendJson(res, 404, { error: '文档不存在' })

    // 恢复：把删除标记清掉，文档回到「我的空间」
    if (isRestore && req.method === 'POST') {
      setDeleted(room, null, '')
      return sendJson(res, 200, { ok: true, id: name, deletedAt: null })
    }

    if (req.method === 'DELETE' && !isRestore) {
      // purge=1 才是彻底删除；默认只是移入回收站
      if (url.searchParams.get('purge') === '1') {
        if (room.conns.size > 0) {
          // 有人正在编辑时拒绝：客户端手里握着 Y.Doc，硬删会造成「删了又回来」的幻觉
          return sendJson(res, 409, { error: 'online', clients: room.conns.size })
        }
        purgeDoc(room)
        return sendJson(res, 200, { ok: true, id: name, purged: true })
      }
      const by = url.searchParams.get('by')?.trim() ?? ''
      const deletedAt = Date.now()
      setDeleted(room, deletedAt, by)
      return sendJson(res, 200, { ok: true, id: name, deletedAt })
    }
  }

  if (path === '/health') {
    return sendJson(res, 200, {
      ok: true,
      rooms: [...rooms.entries()].map(([name, room]) => ({
        name,
        clients: room.conns.size,
      })),
    })
  }

  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('agent-doc collab server\n')
})

const wss = new WebSocketServer({ server })

/** 存活标记：false 表示上一轮 ping 之后没收到 pong */
const alive = new WeakMap<WebSocket, boolean>()

function startHeartbeat() {
  const timer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const conn of [...room.conns.keys()]) {
        if (alive.get(conn) === false) {
          console.log(`[reap] ${room.name} 半开连接，强制断开`)
          conn.terminate()
          continue
        }
        alive.set(conn, false)
        try {
          conn.ping()
        } catch {
          conn.terminate()
        }
      }
    }
  }, HEARTBEAT_MS)
  timer.unref()
  return timer
}

wss.on('connection', (conn, req) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const name = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || 'default'

  // 刚被彻底删除的房间：拒绝重连，防止被复活成空文档
  if (isTombstoned(name)) {
    console.log(`[reject] ${name} 已被彻底删除，拒绝重连`)
    conn.close(4004, 'document deleted')
    return
  }

  const room = getRoom(name)

  room.conns.set(conn, new Set())
  alive.set(conn, true)
  conn.on('pong', () => alive.set(conn, true))

  conn.on('message', (data) => handleMessage(room, conn, data))
  conn.on('error', () => conn.close())
  conn.on('close', () => {
    const ids = room.conns.get(conn) ?? new Set<number>()
    room.conns.delete(conn)
    alive.delete(conn)
    if (ids.size > 0) {
      // 清掉这条连接留下的光标/在线状态，否则别人的界面上会挂着幽灵用户
      awarenessProtocol.removeAwarenessStates(room.awareness, [...ids], null)
    }
    console.log(`[leave] ${name} clients=${room.conns.size}`)
  })

  // 握手第一步：把服务端的 state vector 发给客户端
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MSG_SYNC)
  syncProtocol.writeSyncStep1(encoder, room.doc)
  send(conn, encoding.toUint8Array(encoder))

  // 补齐现有 awareness 状态，新用户能立刻看到已在编辑的人
  const states = room.awareness.getStates()
  if (states.size > 0) {
    const enc = encoding.createEncoder()
    encoding.writeVarUint(enc, MSG_AWARENESS)
    encoding.writeVarUint8Array(
      enc,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]),
    )
    send(conn, encoding.toUint8Array(enc))
  }

  console.log(`[join] ${name} clients=${room.conns.size}`)
})

server.listen(PORT, () => {
  console.log(`collab server listening on ws://localhost:${PORT}`)
  console.log(`snapshot dir: ${DATA_DIR}`)
  console.log(`heartbeat: ${HEARTBEAT_MS}ms`)
  startHeartbeat()
})
