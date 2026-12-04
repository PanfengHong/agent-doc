/**
 * 格式工具栏改造验证：
 *   1. 文档区不再有固定工具条
 *   2. 顶栏「Aa 格式」面板能改段落样式（H1）
 *   3. 选中文字浮出气泡工具条，点击「加粗」生效，取消选中后收起
 * 顺带截三张图做视觉检查。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import * as Y from 'yjs'

const API = 'http://localhost:1234'
const DATA_DIR = resolve(process.cwd(), 'data')
const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rand = Math.random().toString(36).slice(2, 6)
const DOC = `fmt-${rand}`
let failures = 0

function check(name, ok, detail = '') {
  if (ok) console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`)
  }
}

const seed = new Y.Doc()
seed.getMap('meta').set('title', '格式工具栏测试')
seed.getMap('meta').set('createdAt', Date.now())
writeFileSync(
  join(DATA_DIR, `${encodeURIComponent(DOC)}.bin`),
  Buffer.from(Y.encodeStateAsUpdate(seed)),
)
seed.destroy()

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
      throw new Error(`${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`)
    }
    return r.result.value
  }
  async waitFor(expression, timeout = 8000) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      try {
        if (await this.eval(expression)) return true
      } catch {
        // 页面未就绪
      }
      await sleep(120)
    }
    return false
  }
  async shot(path) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path, Buffer.from(r.data, 'base64'))
  }
}

const port = 9720 + Math.floor(Math.random() * 100)
const profile = mkdtempSync(join(tmpdir(), 'edge-fmt-'))
const proc = spawn(
  EDGE,
  ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900', '--no-first-run',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'],
  { stdio: 'ignore' },
)

let wsUrl = null
// Edge 有时只在 IPv6（[::1]）上监听调试端口，逐个主机名试
const HOSTS = ['127.0.0.1', '[::1]', 'localhost']
for (let i = 0; i < 60 && !wsUrl; i++) {
  for (const host of HOSTS) {
    try {
      const res = await fetch(`http://${host}:${port}/json/version`)
      if (res.ok) {
        wsUrl = (await res.json()).webSocketDebuggerUrl
        break
      }
    } catch {
      // 还没起来
    }
  }
  if (!wsUrl) await sleep(200)
}
if (!wsUrl) throw new Error('Edge 调试端口未就绪')
const ws = new WebSocket(wsUrl)
await new Promise((res, rej) => {
  ws.once('open', res)
  ws.once('error', rej)
})
const browser = new Session(ws)
const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' }, false)
const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true }, false)
const page = new Session(ws)
page.sessionId = sessionId
await page.send('Page.enable')
await page.send('Runtime.enable')
await page.send('Page.navigate', { url: `http://localhost:5173/?doc=${DOC}` })

try {
  await page.waitFor(`!!document.querySelector('.doc-prose') && !!window.__docEditor`)
  await page.waitFor(`!!document.querySelector('.format-trigger')`)

  // 铺一段内容，便于选中与截图
  await page.eval(`__docEditor.chain().focus().setContent(${JSON.stringify({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '工具栏改造验证' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '这段文字用来验证选中后是否浮出气泡工具栏，点击加粗应当只影响选中范围。' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '第二段：没有选区时，格式入口在右上角的 Aa 按钮里。' }] },
    ],
  })}).run()`)
  await sleep(500)

  // ---- 1. 固定工具条已移除
  check('文档区不再有固定工具条', !(await page.eval(`!!document.querySelector('.toolbar')`)))
  check(
    '正文上方没有横条状元素',
    await page.eval(`(() => {
      const prose = document.querySelector('.doc-prose')
      const prev = prose?.parentElement?.previousElementSibling
      return !prev || !prev.className.includes('toolbar')
    })()`),
  )
  await page.shot('D:/Project/agent-doc/.fmt-doc.png')

  // ---- 2. 顶栏面板
  await page.eval(`document.querySelector('.format-trigger').click()`)
  check('点击 Aa 打开格式面板', await page.waitFor(`!!document.querySelector('.format-panel')`))
  await page.shot('D:/Project/agent-doc/.fmt-panel.png')

  await page.eval(`document.querySelector('.format-panel .tb-btn[title="标题 1"]').click()`)
  const h1ok = await page.waitFor(`__docEditor.isActive('heading', { level: 1 })`)
  check('面板里的「标题 1」生效', h1ok)

  // 点面板外部关闭（真实的点击由 mousedown+mouseup 组成，缺一不可：
  // 气泡的门控靠 mouseup 复位，只发 mousedown 会把气泡卡在拖选态）
  await page.eval(
    `document.querySelector('.doc-prose').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
     window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))`,
  )
  check('点击外部关闭面板', await page.waitFor(`!document.querySelector('.format-panel')`))

  // ---- 3. 气泡工具条
  const bubbleVisible = `(() => {
    const el = document.querySelector('.bubble-toolbar')
    return !!el && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().height > 0
  })()`

  check('未选中时不显示气泡', !(await page.eval(bubbleVisible)))

  await page.eval(`__docEditor.commands.setTextSelection({ from: 24, to: 34 })`)
  const shown = await page.waitFor(bubbleVisible, 4000)
  check('选中文字后浮出气泡工具条', shown)
  await page.shot('D:/Project/agent-doc/.fmt-bubble.png')

  const before = await page.eval(`__docEditor.state.doc.textBetween(24, 34)`)
  await page.eval(`document.querySelector('.bubble-toolbar .tb-btn[title^="加粗"]').click()`)
  const bold = await page.waitFor(`__docEditor.isActive('bold')`, 4000)
  check('气泡里的「加粗」生效', bold)
  check(
    '只影响选中范围（前后文字未被加粗）',
    await page.eval(`(() => {
      const html = __docEditor.getHTML()
      const strong = (html.match(/<strong>/g) || []).length
      return strong === 1
    })()`),
    before,
  )

  // 收起选区后气泡应消失
  await page.eval(`__docEditor.commands.setTextSelection(3)`)
  check('取消选中后气泡收起', await page.waitFor(`!(${bubbleVisible})`, 4000))
} finally {
  await browser.send('Target.closeTarget', { targetId }, false)
  ws.close()
  proc.kill()
  await sleep(800)
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {}
  await fetch(`${API}/api/docs/${encodeURIComponent(DOC)}?purge=1`, { method: 'DELETE' }).catch(() => {})
}

console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`)
process.exit(failures === 0 ? 0 : 1)
