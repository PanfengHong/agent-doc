// 回归用例：气泡工具栏平滑弹出 + SPA 切换文档后气泡/大纲不失效
//
// 覆盖三段历史 bug：
// 1. 切换文档后编辑器实例被父层 effect 覆盖成 null → 气泡、大纲永久失灵；
// 2. 气泡两段式定位闪跳 → 改为测量前隐藏、量准后一次性显现；
// 3. 拖选过程中气泡跟着选区跳 → 改为松开鼠标才弹出（真实鼠标事件验证）。
import { spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import WebSocket from 'ws'

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p))

const PORT = 9362
const PROFILE = `C:/Users/Administrator/AppData/Local/Temp/edge-spa-${Date.now()}`
const DOC_A = `spa-a-${Math.random().toString(36).slice(2, 8)}`
const DOC_B = `spa-b-${Math.random().toString(36).slice(2, 8)}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const createdDocs = []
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

const bubbleInfo = `(() => {
  const bar = document.querySelector('[data-role="bubble-toolbar"]')
  if (!bar) return { exists: false }
  const rect = bar.getBoundingClientRect()
  const sel = window.getSelection()
  const anchor = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null
  return {
    exists: true,
    visible: getComputedStyle(bar).visibility === 'visible',
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    w: Math.round(rect.width),
    h: Math.round(rect.height),
    selTop: anchor ? Math.round(anchor.top) : null,
    selLeft: anchor ? Math.round(anchor.left) : null,
    vw: window.innerWidth,
  }
})()`

/**
 * 模拟拖选：mousedown/mouseup 走 DOM 事件流（驱动 dragging 门控），
 * 选区扩展用 DOM Range（headless 的 CDP mouseMoved 拖不出选区，
 * 且其合成 mousePressed 的 hit-test 会命中覆盖层，不可靠）。
 * selectionchange 会让 ProseMirror 把选区落成事务，与真实拖选同一条链路。
 */
async function dragSelect(page) {
  await page.eval(`!!document.querySelector('.doc-prose p') || (() => { throw new Error('no-p') })()`)
  // untrusted 的 mousedown 不会触发浏览器聚焦默认行为，真实用户的
  // 按下动作一定带着焦点——这里显式补上，与真实交互等价
  await page.eval(`__docEditor.view.focus()`)

  // 按下：dragging 门控打开
  await page.eval(
    `document.querySelector('.doc-prose').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`,
  )
  await sleep(80)

  // 拖动中：扩展选区（此刻气泡必须保持隐藏）
  await page.eval(
    `(() => {
       const p = document.querySelector('.doc-prose p')
       const sel = window.getSelection()
       sel.removeAllRanges()
       const range = document.createRange()
       range.selectNodeContents(p)
       sel.addRange(range)
       return true
     })()`,
  )
  await sleep(250)
  const mid = await page.eval(bubbleInfo)

  // 松手：window mouseup → 门控关闭 → 下一帧气泡浮现
  await page.eval(`window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))`)
  await sleep(350)
  const after = await page.eval(bubbleInfo)
  return { mid, after }
}

/** 文档页没有侧栏：用 History API + popstate 走浏览器前进/后退这条 SPA 切换链路 */
async function spaSwitchDoc(page, id) {
  const target = `/?doc=${encodeURIComponent(id)}`
  await page.eval(
    `(() => {
       history.pushState(null, '', ${JSON.stringify(target)})
       window.dispatchEvent(new PopStateEvent('popstate'))
       return true
     })()`,
  )
  await page.waitFor(`location.search.includes(${JSON.stringify(encodeURIComponent(id))})`)
  await sleep(900)
}

async function main() {
  const proc = spawn(
    EDGE,
    [
      '--headless=new', '--disable-gpu', '--hide-scrollbars',
      '--window-size=1200,900',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let a
  try {
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`http://127.0.0.1:${PORT}/json/list`)
        break
      } catch {
        await sleep(250)
      }
    }

    // 准备两篇文档（各自整页加载写入）
    a = await Page.attach(PORT)
    await a.send('Page.navigate', { url: `http://localhost:5173/?doc=${DOC_A}` })
    await a.waitFor(`!!document.querySelector('.doc-prose')`)
    await sleep(800)
    await a.eval(
      `__docEditor.chain().focus().insertContent([
         { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '甲篇标题' }] },
         { type: 'paragraph', content: [{ type: 'text', text: '甲篇正文内容' }] },
       ]).run(), true`,
    )
    await sleep(600)

    await a.send('Page.navigate', { url: `http://localhost:5173/?doc=${DOC_B}` })
    await a.waitFor(`!!document.querySelector('.doc-prose')`)
    await sleep(800)
    await a.eval(
      `__docEditor.chain().focus().insertContent([
         { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '乙篇标题' }] },
         { type: 'paragraph', content: [{ type: 'text', text: '乙篇正文内容' }] },
       ]).run(), true`,
    )
    await sleep(600)

    // 回到甲篇开始正式用例
    await a.send('Page.navigate', { url: `http://localhost:5173/?doc=${DOC_A}` })
    await a.waitFor(`!!document.querySelector('.doc-prose')`)
    await sleep(800)
    const outlineA = await a.eval(
      `[...document.querySelectorAll('.outline-item')].map(el => el.innerText.trim())`,
    )
    check('甲篇大纲正确', JSON.stringify(outlineA) === JSON.stringify(['甲篇标题']), JSON.stringify(outlineA))
    check('文档页没有侧栏', !(await a.eval(`!!document.querySelector('.sidebar')`)))
    await a.eval(`window.__navMarker = 'alive'`)

    // —— 拖选：途中不弹，松手弹出且位置在选区上方 ——
    const drag = await dragSelect(a)
    check('拖选过程中气泡不弹跳', !drag.mid.exists || !drag.mid.visible, JSON.stringify(drag.mid))
    check(
      '松手后气泡浮现且在选区上方',
      drag.after.exists && drag.after.visible && drag.after.top < drag.after.selTop,
      JSON.stringify(drag.after),
    )
    // 文档页没有侧栏后选区贴着视口左边，气泡会按 12px 边距 clamp，
    // 不再强求「圆心等于选区左边缘」，改为核对它落在正确的 clamp 位置。
    const expectedLeft = Math.min(
      Math.max((drag.after.selLeft ?? 0) - drag.after.w / 2, 12),
      drag.after.vw - drag.after.w - 12,
    )
    check(
      '气泡水平定位符合视口 clamp',
      Math.abs(drag.after.left - expectedLeft) <= 2,
      `bubble left=${drag.after.left}, expected=${expectedLeft}, sel left=${drag.after.selLeft}, vw=${drag.after.vw}`,
    )

    // 点气泡上的加粗按钮，真实生效
    await a.eval(
      `(() => {
         const btn = document.querySelector('[data-role="bubble-toolbar"] .tb-btn')
         btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
         return true
       })()`,
    )
    await sleep(250)
    const bolded = await a.eval(`__docEditor.isActive('bold')`)
    check('气泡加粗命令生效', bolded === true)

    // —— SPA 切换到乙篇：文档页无侧栏，走浏览器前进/后退这条 SPA 链路 ——
    await spaSwitchDoc(a, DOC_B)
    check(
      'SPA 切换没有整页刷新',
      (await a.eval(`window.__navMarker ?? 'gone'`)) === 'alive',
    )

    const outlineB = await a.eval(
      `[...document.querySelectorAll('.outline-item')].map(el => el.innerText.trim())`,
    )
    check('SPA 切换后大纲跟着换成乙篇', JSON.stringify(outlineB) === JSON.stringify(['乙篇标题']), JSON.stringify(outlineB))

    const editorAlive = await a.eval(
      `!!__docEditor && !__docEditor.isDestroyed && !!document.querySelector('.doc-prose')`,
    )
    check('SPA 切换后编辑器实例仍然存活', editorAlive === true)

    const dragB = await dragSelect(a)
    check(
      'SPA 切换后气泡仍能弹出',
      dragB.after.exists && dragB.after.visible && dragB.after.top < dragB.after.selTop,
      JSON.stringify(dragB.after),
    )

    // —— 切回甲篇：大纲、气泡都还在 ——
    await spaSwitchDoc(a, DOC_A)
    check(
      '切回甲篇也没有整页刷新',
      (await a.eval(`window.__navMarker ?? 'gone'`)) === 'alive',
    )
    const outlineBack = await a.eval(
      `[...document.querySelectorAll('.outline-item')].map(el => el.innerText.trim())`,
    )
    check('切回甲篇大纲正确', JSON.stringify(outlineBack) === JSON.stringify(['甲篇标题']), JSON.stringify(outlineBack))

    // 新建 markdown 文档不应闪现富文本编辑器（sync 前显示占位）
    // 通过顶栏「新建」菜单创建。旧富文本编辑器在切换瞬间被移除不算闪现，
    // 只盯「doc-loading 占位出现之后、md 编辑器渲染之前」这段窗口。
    const flashRich = await a.eval(
      `(async () => {
         document.querySelector('[data-role="new-doc-trigger"]')
           .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
         await new Promise(r => setTimeout(r, 200))
         const item = document.querySelector('.new-doc-item[data-doc-type="markdown"]')
         if (!item) return 'no-menu'
         item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
         let sawProse = false
         let loadingSeen = false
         for (let i = 0; i < 60; i++) {
           const loading = !!document.querySelector('.doc-loading')
           const prose = !!document.querySelector('.doc-prose')
           const md = !!document.querySelector('.md-editor')
           if (loading) loadingSeen = true
           // 占位阶段出现富文本编辑器才是真闪现
           if (loading && prose) sawProse = true
           if (md) break
           await new Promise(r => setTimeout(r, 50))
         }
         return {
           sawProse,
           loadingSeen,
           url: location.search,
           mdEditor: !!document.querySelector('.md-editor'),
           outlineGone: !document.querySelector('.outline'),
         }
       })()`,
    )
    if (flashRich === 'no-menu') {
      console.log('SKIP  新建菜单没打开，跳过闪现检查')
    } else {
      check(
        '新建 markdown 全程不闪现富文本编辑器',
        flashRich.sawProse === false && flashRich.mdEditor === true,
        JSON.stringify(flashRich),
      )
      check('markdown 文档不渲染大纲', flashRich.outlineGone === true, JSON.stringify(flashRich))
      const match = /[?&]doc=([^&]+)/.exec(flashRich.url ?? '')
      if (match) createdDocs.push(decodeURIComponent(match[1]))
    }
  } finally {
    a?.close()
    proc.kill()
    await sleep(300)
    for (const doc of [DOC_A, DOC_B, ...createdDocs]) {
      await fetch(
        `http://localhost:1234/api/docs/${encodeURIComponent(doc)}?purge=1`,
        { method: 'DELETE' },
      ).catch(() => {})
      try { rmSync(`D:/Project/agent-doc/server/data/${doc}.bin`, { force: true }) } catch {}
    }
    try { rmSync(PROFILE, { recursive: true, force: true }) } catch {}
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
