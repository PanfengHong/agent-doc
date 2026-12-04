// 回归用例：A 的光标停在标题里，B 的大纲标题不能混入 A 的用户名
import { spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import WebSocket from 'ws'

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p))

const PORT = 9359
const PROFILE = `C:/Users/Administrator/AppData/Local/Temp/edge-outline-${Date.now()}`
const DOC = `outline-cursor-${Math.random().toString(36).slice(2, 8)}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
}

class Page {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg)
        this.pending.delete(msg.id)
      }
    })
  }

  static async attach(port, index = 0) {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`)
    const list = (await res.json()).filter((t) => t.type === 'page')
    const ws = new WebSocket(list[index].webSocketDebuggerUrl, {
      maxPayload: 64 * 1024 * 1024,
    })
    await new Promise((r, j) => {
      ws.once('open', r)
      ws.once('error', j)
    })
    const page = new Page(ws)
    await page.send('Runtime.enable')
    return page
  }

  static async open(port, url) {
    await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
      method: 'PUT',
    })
    await sleep(600)
    const list = (await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json()).filter((t) => t.type === 'page')
    const target = list.find((t) => t.url.includes(encodeURIComponent(url).slice(0, 20)) || t.url.includes(url))
    const ws = new WebSocket(target.webSocketDebuggerUrl, {
      maxPayload: 64 * 1024 * 1024,
    })
    await new Promise((r, j) => {
      ws.once('open', r)
      ws.once('error', j)
    })
    const page = new Page(ws)
    await page.send('Runtime.enable')
    return page
  }

  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res.result?.exceptionDetails) {
      throw new Error(
        res.result.exceptionDetails.exception?.description ??
          res.result.exceptionDetails.text,
      )
    }
    return res.result?.result?.value
  }

  async waitFor(expression, timeout = 12000) {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await this.eval(expression)) return true
      await sleep(200)
    }
    return false
  }

  close() {
    this.ws.close()
  }
}

const OUTLINE = `[...document.querySelectorAll('.outline-item')].map(el => el.innerText.trim())`

async function main() {
  const proc = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--window-size=1200,900',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let a, b
  try {
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`http://127.0.0.1:${PORT}/json/list`)
        break
      } catch {
        await sleep(250)
      }
    }

    const url = `http://localhost:5173/?doc=${DOC}`
    a = await Page.attach(PORT)
    await a.send('Page.navigate', { url })
    await a.waitFor(`!!document.querySelector('.doc-prose')`)
    await sleep(800)

    // A 写入两个标题
    await a.eval(
      `__docEditor.chain().focus().insertContent([
         { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '技术方案' }] },
         { type: 'paragraph', content: [{ type: 'text', text: '正文段落' }] },
         { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '协同编辑' }] },
         { type: 'paragraph', content: [{ type: 'text', text: '另一段' }] },
       ]).run(), true`,
    )
    await sleep(800)

    b = await Page.open(PORT, url)
    await b.waitFor(`!!document.querySelector('.outline-item')`)
    const outlineBefore = await b.eval(OUTLINE)
    console.log('B 大纲（A 光标未进标题）:', JSON.stringify(outlineBefore))
    check('基础大纲正确', JSON.stringify(outlineBefore) === JSON.stringify(['技术方案', '协同编辑']))

    // A 把光标放进第一个标题内部 → B 的视图会在该标题里渲染 A 的光标与名牌
    await a.eval(
      `(() => {
         let target = null
         __docEditor.state.doc.descendants((node, pos) => {
           if (node.type.name === 'heading' && target === null) target = pos + 1
         })
         __docEditor.chain().focus().setTextSelection(target + 1).run()
         return true
       })()`,
    )
    await a.eval(`__docEditor.view.focus(), true`)
    await sleep(1200)

    // 先确认 B 的标题里确实出现了光标名牌（否则用例是空的）
    const carets = await b.eval(
      `document.querySelectorAll('.doc-prose h1 .collaboration-cursor__caret, .doc-prose h2 .collaboration-cursor__caret').length`,
    )
    console.log('B 视图里标题内的光标节点数:', carets)
    check('前置条件：B 的标题里确实有 A 的光标装饰', carets > 0)

    const outlineAfter = await b.eval(OUTLINE)
    console.log('B 大纲（A 光标在标题内）:', JSON.stringify(outlineAfter))
    check(
      '大纲标题不混入用户名',
      JSON.stringify(outlineAfter) === JSON.stringify(['技术方案', '协同编辑']),
      JSON.stringify(outlineAfter),
    )

    // 关键：大纲只在 docChanged 时重建。B 在正文里敲字触发重建，
    // 此刻 A 的光标仍停在标题里，重建读到的是含名牌的标题 DOM。
    await b.eval(
      `__docEditor.chain().focus('end').insertContent({ type: 'paragraph', content: [{ type: 'text', text: '触发大纲重建' }] }).run(), true`,
    )
    await sleep(900)
    const carets2 = await b.eval(
      `document.querySelectorAll('.doc-prose h1 .collaboration-cursor__caret, .doc-prose h2 .collaboration-cursor__caret').length`,
    )
    const outlineRebuilt = await b.eval(OUTLINE)
    console.log('B 大纲（重建后）:', JSON.stringify(outlineRebuilt), 'carets=', carets2)
    check(
      '重建后大纲仍不含用户名',
      JSON.stringify(outlineRebuilt) === JSON.stringify(['技术方案', '协同编辑']),
      JSON.stringify(outlineRebuilt),
    )
  } finally {
    a?.close()
    b?.close()
    proc.kill()
    try {
      rmSync(`D:/Project/agent-doc/server/data/${DOC}.bin`, { force: true })
    } catch {}
    try {
      rmSync(PROFILE, { recursive: true, force: true })
    } catch {}
  }

  const failed = results.filter((r) => !r.ok)
  console.log(
    `\n${results.length - failed.length}/${results.length} 通过` +
      (failed.length ? `，失败: ${failed.map((f) => f.name).join(', ')}` : ''),
  )
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('运行失败:', e)
  process.exit(1)
})
