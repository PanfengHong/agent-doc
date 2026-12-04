import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { getCachedUser } from './auth'
import { flushMetaWrite, getMetaOrigin } from './meta'
import { seedDoc, type DocType } from './doctypes'

export interface Identity {
  name: string
  color: string
}

export interface CollabSession {
  docId: string
  doc: Y.Doc
  provider: WebsocketProvider
  identity: Identity
}

const PALETTE = [
  '#3370ff',
  '#14c9c9',
  '#f76964',
  '#ff8800',
  '#7b61ff',
  '#00b42a',
  '#eb2f96',
  '#0fc6c2',
]

/** 从 URL 读当前文档 id；popstate（前进/后退）时也要用它重新解析 */
export function readDocId(): string {
  const id = new URLSearchParams(window.location.search).get('doc')
  return id && id.trim() ? id.trim() : 'welcome'
}

/** 带 doc 参数的链接是「直接打开文档」，不需要先登录 */
export function hasDocParam(): boolean {
  const id = new URLSearchParams(window.location.search).get('doc')
  return Boolean(id && id.trim())
}/**
 * 身份存 sessionStorage：同一个浏览器的两个标签页会拿到不同身份，
 * 这样才能演示「两个人同时编辑」。用 localStorage 里的自增序号保证不撞名。
 */
function readIdentity(): Identity {
  // 已登录账号直接用昵称，让协作者光标牌与文档管理里显示同一个人
  const account = getCachedUser()
  if (account) return { name: account.displayName, color: PALETTE[0] }

  const KEY = 'agent-doc:identity:v2'
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as Identity

    const seqKey = 'agent-doc:seq'
    let stored = localStorage.getItem(seqKey)
    // 首次访问时用一个随机起点播种，否则每个浏览器 profile 都从 1 开始，
    // 不同人打开页面会全叫「访客 1」，头像栏看不出区别。
    if (!stored) {
      stored = String(1 + Math.floor(Math.random() * 80))
      localStorage.setItem(seqKey, stored)
    }
    const seq = Number(stored) + 1
    localStorage.setItem(seqKey, String(seq))

    const identity: Identity = {
      name: `访客 ${seq}`,
      color: PALETTE[(seq - 1) % PALETTE.length],
    }
    sessionStorage.setItem(KEY, JSON.stringify(identity))
    return identity
  } catch {
    return { name: '访客', color: PALETTE[0] }
  }
}

function resolveServerUrl(): string {
  const configured = import.meta.env.VITE_WS_URL
  if (configured) return configured
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${window.location.hostname}:1234`
}

function createSession(docId: string): CollabSession {
  const identity = readIdentity()
  const doc = new Y.Doc()

  const provider = new WebsocketProvider(resolveServerUrl(), docId, doc, {
    connect: true,
  })

  // 先把本地身份挂上去，编辑器挂载前头像栏就有内容
  provider.awareness.setLocalStateField('user', identity)

  return { docId, doc, provider, identity }
}

/**
 * 会话必须是模块级单例。
 * React 18 的 StrictMode 会双执行 effect，若在组件里 new Y.Doc / new WebsocketProvider
 * 就会产生两条连接、两份文档，症状是「自己改的内容重复出现」。
 */
let session: CollabSession | null = null

export function getSession(): CollabSession {
  if (!session) session = createSession(readDocId())
  return session
}

/**
 * SPA 内切换文档：销毁旧会话（断开旧房间 WS、释放 Y.Doc）再建新会话。
 * 与整页跳转的区别：侧栏、顶栏、大纲这些外围 UI 不重挂载，
 * 只是编辑器随 deps 重建并重新同步新文档，没有白屏。
 */
export function switchDoc(docId: string): CollabSession {
  if (session && session.docId === docId) return session
  if (session) {
    // 修改时间是防抖写入的：先把没落笔的那次冲掉，再销毁旧会话
    flushMetaWrite()
    session.provider.destroy()
    session.doc.destroy()
  }
  session = createSession(docId)
  return session
}

/**
 * 新建文档：切到新 id 的会话，并把类型与初始骨架写进它的 Y.Doc。
 *
 * 不在服务端开一个「创建文档」接口，是因为协同服务本来就按需建房间——
 * 客户端连上不存在的房间即创建。初始内容走同一条 CRDT 通道写下去，
 * 服务端只负责转发与落盘，不用重复一套 seed 逻辑。
 */
export function openNewDoc(docId: string, type: DocType): CollabSession {
  if (session) {
    flushMetaWrite()
    session.provider.destroy()
    session.doc.destroy()
  }
  session = createSession(docId)
  seedDoc(session.doc, type, getMetaOrigin())
  return session
}

export function destroySession() {
  flushMetaWrite()
  session?.provider.destroy()
  session?.doc.destroy()
  session = null
}

/** 昵称修改后同步当前会话的 awareness，让协作者立刻看到新名字 */
export function refreshAccountIdentity(name: string) {
  if (!session) return
  session.identity.name = name
  session.provider.awareness.setLocalStateField('user', session.identity)
}

// 开发时改代码会重新执行本模块，模块级单例随之丢失。
// 不销毁旧 provider 的话，每热更一次就多留一条 WS 连接和一份 awareness，
// 头像栏会越攒越多。
if (import.meta.hot) {
  import.meta.hot.dispose(() => destroySession())
}
