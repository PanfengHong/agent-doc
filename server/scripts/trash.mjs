/**
 * 删除文档（回收站）端到端验证：
 *   A. 接口层：软删除 / 恢复 / 彻底删除 / 有人在线时拒删
 *   B. 界面层：顶栏进入 /manage → 删除按钮 → 确认弹窗 → 卡片消失 → 打开下一篇
 *              已删文档经接口恢复 / 彻底删除；别人删掉你正开着的文档 → 横幅提示 → 就地恢复
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'

const API = 'http://localhost:1234'
const DATA_DIR = resolve(process.cwd(), 'data')
const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rand = Math.random().toString(36).slice(2, 7)
const created = []
let failures = 0

function check(name, ok, detail = '') {
  if (ok) console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`)
  }
}

function snapshotPath(id) {
  return join(DATA_DIR, `${encodeURIComponent(id)}.bin`)
}

/** 直接写快照文件造一篇文档，省得为了几条数据起 WS 客户端 */
function seedDoc(id, title) {
  const doc = new Y.Doc()
  const meta = doc.getMap('meta')
  meta.set('title', title)
  meta.set('createdAt', Date.now())
  meta.set('updatedAt', Date.now())
  writeFileSync(snapshotPath(id), Buffer.from(Y.encodeStateAsUpdate(doc)))
  doc.destroy()
  created.push(id)
}

async function listDocs(scope = 'active') {
  const res = await fetch(`${API}/api/docs${scope === 'trash' ? '?trash=1' : ''}`)
  return res.json()
}

async function apiDelete(id, purge = false, by = '') {
  const res = await fetch(
    `${API}/api/docs/${encodeURIComponent(id)}?${purge ? 'purge=1' : `by=${encodeURIComponent(by)}`}`,
    { method: 'DELETE' },
  )
  return { status: res.status, body: await res.json().catch(() => null) }
}

async function apiRestore(id) {
  const res = await fetch(`${API}/api/docs/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

// ---------------------------------------------------------------- 接口层
async function apiTests() {
  const id = `trash-${rand}-a`
  const title = `回收站测试 ${rand}`
  seedDoc(id, title)

  let active = await listDocs()
  check('新建文档出现在我的空间', active.some((d) => d.id === id))

  const soft = await apiDelete(id, false, '访客 99')
  check('软删除返回 200', soft.status === 200, `status=${soft.status}`)

  active = await listDocs()
  const trash = await listDocs('trash')
  const inTrash = trash.find((d) => d.id === id)
  check('软删除后从我的空间消失', !active.some((d) => d.id === id))
  check('软删除后出现在回收站', Boolean(inTrash))
  check('记录删除人', inTrash?.deletedBy === '访客 99', `deletedBy=${inTrash?.deletedBy}`)
  check('快照文件仍在（内容未丢）', existsSync(snapshotPath(id)))

  const back = await apiRestore(id)
  check('恢复返回 200', back.status === 200, `status=${back.status}`)
  active = await listDocs()
  check('恢复后回到我的空间', active.some((d) => d.id === id))
  check('恢复后回收站不再出现', !(await listDocs('trash')).some((d) => d.id === id))
  check('恢复后删除标记已清除', active.find((d) => d.id === id)?.deletedAt === null)

  // 有人在线时禁止彻底删除
  const liveId = `trash-${rand}-live`
  seedDoc(liveId, `在线拒绝删除 ${rand}`)
  const ws = new WebSocket(`ws://localhost:1234/${encodeURIComponent(liveId)}`)
  await new Promise((res, rej) => {
    ws.once('open', res)
    ws.once('error', rej)
  })
  // 完成 sync 握手，确保服务端把这个连接算进房间
  const enc = encoding.createEncoder()
  encoding.writeVarUint(enc, 0)
  syncProtocol.writeSyncStep1(enc, new Y.Doc())
  ws.send(encoding.toUint8Array(enc))
  await sleep(300)

  const refused = await apiDelete(liveId, true)
  check('有人在线时彻底删除被拒', refused.status === 409, `status=${refused.status} code=${refused.body?.error}`)
  check('拒删时快照仍在', existsSync(snapshotPath(liveId)))

  ws.close()
  await sleep(300)
  const purged = await apiDelete(liveId, true)
  check('离线后彻底删除成功', purged.status === 200, `status=${purged.status}`)
  check('彻底删除后快照已移除', !existsSync(snapshotPath(liveId)))
  active = await listDocs()
  check('彻底删除后不在任何列表', !active.some((d) => d.id === liveId))

  // 墓碑：垂死的客户端立刻重连，服务端必须拒绝，不能让它把房间复活成空文档
  const zombie = new WebSocket(`ws://localhost:1234/${encodeURIComponent(liveId)}`)
  const zombieClosed = new Promise((resolve) => {
    zombie.on('close', (code) => resolve(code))
    zombie.on('error', () => resolve(-1))
  })
  const closeCode = await Promise.race([zombieClosed, sleep(3000).then(() => 'still-open')])
  zombie.terminate()
  check('删除后重连被墓碑拒绝', closeCode === 4004, `closeCode=${closeCode}`)

  const missing = await apiDelete(`trash-${rand}-ghost`, true)
  check('删除不存在的文档返回 404', missing.status === 404, `status=${missing.status}`)
}

// ---------------------------------------------------------------- CDP
class Session {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.sessionId = null
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      const hit = msg.id ? this.pending.get(msg.id) : null
      if (!hit) return
      this.pending.delete(msg.id)
      if (msg.error) hit.reject(new Error(msg.error.message))
      else hit.resolve(msg.result)
    })
  }

  send(method, params = {}, useSession = true) {
    const id = ++this.seq
    const payload = { id, method, params }
    if (useSession && this.sessionId) payload.sessionId = this.sessionId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify(payload))
    })
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (r.exceptionDetails) {
      throw new Error(
        `${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`,
      )
    }
    return r.result.value
  }

  async waitFor(expression, timeout = 8000) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      try {
        if (await this.eval(expression)) return true
      } catch {
        // 页面还没就绪，继续等
      }
      await sleep(120)
    }
    return false
  }
}

async function launchEdge() {
  if (!EDGE) throw new Error('找不到 Edge')
  const port = 9420 + Math.floor(Math.random() * 200)
  const profile = mkdtempSync(join(tmpdir(), 'edge-trash-'))
  const proc = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1440,900',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let wsUrl = null
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) {
        wsUrl = (await res.json()).webSocketDebuggerUrl
        break
      }
    } catch {
      // 还没起来
    }
    await sleep(200)
  }
  if (!wsUrl) throw new Error('Edge 调试端口未就绪')

  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.once('open', res)
    ws.once('error', rej)
  })

  const browser = new Session(ws)
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' }, false)
  const { sessionId } = await browser.send(
    'Target.attachToTarget',
    { targetId, flatten: true },
    false,
  )
  const page = new Session(ws)
  page.sessionId = sessionId

  return {
    page,
    async close() {
      try {
        await browser.send('Target.closeTarget', { targetId }, false)
      } catch {
        // ignore
      }
      ws.close()
      proc.kill()
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(profile, { recursive: true, force: true })
          break
        } catch {
          await sleep(200)
        }
      }
    },
  }
}

// 管理页给每个文档卡片/列表行加了 data-doc-id，直接用 id 定位最稳
const cardQuery = (id) => `document.querySelector('[data-doc-id="${id}"]')`

// /manage 需要登录态：直接调接口拿 token，再写进当前页面 localStorage。
async function seedLogin(page) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'demo', password: 'demo123' }),
  })
  const { token, user } = await res.json()
  if (!token) throw new Error('测试账号 demo 登录失败')
  await page.eval(
    `localStorage.setItem('agent-doc:token', ${JSON.stringify(token)});
     localStorage.setItem('agent-doc:user', ${JSON.stringify(JSON.stringify(user))});
     true`,
  )
}

async function uiTests() {
  const edge = await launchEdge()
  const { page } = edge
  try {
    const victimId = `trash-${rand}-ui`
    const victimTitle = `界面删除 ${rand}`
    const keeperId = `trash-${rand}-keep`
    const keeperTitle = `保留文档 ${rand}`
    seedDoc(victimId, victimTitle)
    seedDoc(keeperId, keeperTitle)
    const docUrl = (id) => `http://localhost:5173/?doc=${encodeURIComponent(id)}`

    await page.send('Page.enable')
    await page.send('Runtime.enable')
    await page.send('Page.navigate', { url: docUrl(victimId) })
    const ready = await page.waitFor(`!!document.querySelector('.doc-prose')`)
    check('页面挂载成功', ready)
    check('文档页没有侧栏', !(await page.eval(`!!document.querySelector('.sidebar')`)))

    // 让 App 从缓存里读到登录态，再挂个标记验证后续跳转不整页刷新
    await seedLogin(page)
    await page.send('Page.navigate', { url: docUrl(victimId) })
    await page.waitFor(`!!document.querySelector('.doc-prose')`)
    await page.eval(`window.__navMarker = 'alive'`)

    // ---- 1. 顶栏进管理页 → 点删除 → 弹窗，取消不产生任何变化
    await page.eval(`document.querySelector('[data-role="manage-link"]').click()`)
    await page.waitFor(`!!document.querySelector('.mgr')`)
    await page.waitFor(`!!${cardQuery(victimId)}`, 8000)

    await page.eval(`${cardQuery(victimId)}.querySelector('[data-role="doc-delete"]').click()`)
    const dialogUp = await page.waitFor(`!!document.querySelector('.dialog')`)
    check('点击删除弹出确认框', dialogUp)
    const dialogTitle = await page.eval(`document.querySelector('.dialog-title')?.textContent`)
    check('弹窗文案是「移入回收站」', dialogTitle === '移入回收站？', dialogTitle)
    check('未确认时文档还在管理页', Boolean(await page.eval(`!!${cardQuery(victimId)}`)))

    await page.eval(`document.querySelector('[data-role="cancel"]').click()`)
    const closed = await page.waitFor(`!document.querySelector('.dialog')`)
    check('取消后弹窗关闭', closed)
    check(
      '取消后文档仍在我的空间',
      (await listDocs()).some((d) => d.id === victimId),
    )

    // ---- 2. 确认删除 → 管理页卡片消失 → 打开下一篇
    await page.eval(`${cardQuery(victimId)}.querySelector('[data-role="doc-delete"]').click()`)
    await page.waitFor(`!!document.querySelector('.dialog')`)
    await page.eval(`document.querySelector('[data-role="confirm"]').click()`)

    const goneFromManager = await page.waitFor(`!${cardQuery(victimId)}`)
    check('删除后管理页卡片消失', goneFromManager)
    const activeAfter = await listDocs()
    check('删除后不在我的空间', !activeAfter.some((d) => d.id === victimId))
    check(
      '删除后进入回收站',
      (await listDocs('trash')).some((d) => d.id === victimId),
    )

    await page.waitFor(`!!${cardQuery(keeperId)}`, 8000)
    await page.eval(
      `${cardQuery(keeperId)}.querySelector('.mgr-card-open, .mgr-row-name').click()`,
    )
    const openedKeeper = await page.waitFor(
      `location.search.includes('${encodeURIComponent(keeperId)}')`,
      8000,
    )
    check('管理页能打开文档', openedKeeper)
    const urlNow = await page.eval(`location.search`)
    check('当前打开的不是已删除文档', !urlNow.includes(encodeURIComponent(victimId)), urlNow)
    const editorReady = await page.waitFor(
      `!!document.querySelector('.doc-prose, .md-source, .mm-canvas, .sh-grid')`,
      6000,
    )
    if (!editorReady) {
      console.log(
        '  诊断 url:',
        await page.eval(`location.search`),
        'root:',
        await page.eval(`document.getElementById('root')?.innerHTML.length`),
      )
    }
    check('打开后编辑器仍可用', editorReady)
    check(
      '管理页到文档页没有整页刷新',
      (await page.eval(`window.__navMarker ?? 'gone'`)) === 'alive',
    )

    // ---- 3. 回收站入口：列表 / 恢复 / 彻底删除都能在界面上完成
    await page.eval(`document.querySelector('[data-role="manage-link"]').click()`)
    await page.waitFor(`!!document.querySelector('.mgr')`)
    await page.eval(`document.querySelector('[data-role="trash-entry"]').click()`)
    const trashOpen = await page.waitFor(
      `document.querySelector('.mgr-heading h1')?.textContent === '回收站' && !!${cardQuery(victimId)}`,
      8000,
    )
    check('管理页能进入回收站', trashOpen)
    check('删除的文档出现在回收站', Boolean(await page.eval(`!!${cardQuery(victimId)}`)))
    check(
      '回收站里没有「新建」入口',
      !(await page.eval(`!!document.querySelector('[data-role="mgr-create-trigger"]')`)),
    )

    // 恢复：卡片消失，文档回到我的空间
    await page.eval(`${cardQuery(victimId)}.querySelector('[data-role="trash-restore"]').click()`)
    const restoredGone = await page.waitFor(`!${cardQuery(victimId)}`, 8000)
    check('界面恢复后回收站卡片消失', restoredGone)
    check(
      '界面恢复后回到我的空间',
      (await listDocs()).some((d) => d.id === victimId && d.deletedAt === null),
    )

    // 彻底删除：回到我的空间再删一次，从回收站点「彻底删除」并确认
    await page.eval(`document.querySelector('[data-role="trash-back"]').click()`)
    await page.waitFor(`!!${cardQuery(victimId)}`, 8000)
    const trashedAgain = await apiDelete(victimId, false, '演示用户')
    check('再次移入回收站成功', trashedAgain.status === 200, `status=${trashedAgain.status}`)
    await page.eval(`document.querySelector('[data-role="trash-entry"]').click()`)
    await page.waitFor(`!!${cardQuery(victimId)}`, 8000)
    await page.eval(`${cardQuery(victimId)}.querySelector('[data-role="trash-purge"]').click()`)
    await page.waitFor(`!!document.querySelector('.dialog')`)
    const purgeTitle = await page.eval(`document.querySelector('.dialog-title')?.textContent`)
    check('彻底删除有二次确认', purgeTitle === '彻底删除？', purgeTitle)
    await page.eval(`document.querySelector('[data-role="confirm"]').click()`)
    const purgedGone = await page.waitFor(`!${cardQuery(victimId)}`, 8000)
    check('界面彻底删除后卡片消失', purgedGone)
    check('彻底删除后快照文件已移除', !existsSync(snapshotPath(victimId)))
    check(
      '彻底删除后不在任何列表',
      !(await listDocs()).some((d) => d.id === victimId),
    )

    // 回到我的空间，再打开保留文档，继续验「别人删掉你正开着的文档」
    await page.eval(`document.querySelector('[data-role="trash-back"]').click()`)
    await page.waitFor(`!!${cardQuery(keeperId)}`, 8000)
    await page.eval(
      `${cardQuery(keeperId)}.querySelector('.mgr-card-open, .mgr-row-name').click()`,
    )
    await page.waitFor(`!!document.querySelector('.doc-prose')`, 8000)

    // ---- 4. 别人删掉你正开着的文档：横幅提示 + 就地恢复
    check('横幅初始不显示', !(await page.eval(`!!document.querySelector('.trash-banner')`)))
    const r = await apiDelete(keeperId, false, '访客 7')
    check('他人删除接口成功', r.status === 200)

    const bannerUp = await page.waitFor(`!!document.querySelector('.trash-banner')`, 6000)
    check('在线端出现回收站横幅', bannerUp)
    const bannerText = await page.eval(`document.querySelector('.trash-banner')?.textContent ?? ''`)
    check('横幅标明删除人', bannerText.includes('访客 7'), bannerText.slice(0, 40))

    await page.eval(`document.querySelector('.trash-banner-btn').click()`)
    const bannerGone = await page.waitFor(`!document.querySelector('.trash-banner')`, 6000)
    check('就地恢复后横幅消失', bannerGone)
    check(
      '就地恢复后文档回到我的空间',
      (await listDocs()).some((d) => d.id === keeperId && d.deletedAt === null),
    )
  } finally {
    await edge.close()
  }
}

async function cleanup() {
  for (const id of created) {
    try {
      if (existsSync(snapshotPath(id))) unlinkSync(snapshotPath(id))
    } catch {
      // ignore
    }
    await apiDelete(id, true).catch(() => {})
  }
}

try {
  console.log('A. 接口层')
  await apiTests()
  console.log('B. 界面层')
  await uiTests()
} catch (err) {
  failures++
  console.log('异常：', err instanceof Error ? err.message : err)
} finally {
  await cleanup()
}

console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`)
process.exit(failures === 0 ? 0 : 1)
