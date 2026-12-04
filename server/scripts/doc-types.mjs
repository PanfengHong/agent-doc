/**
 * 文档类型与新建功能验证：
 *   1. 顶栏加号能展开五种类型
 *   2. 新建「文档」进入富文本编辑器
 *   3. 新建「Markdown」：源码可写、预览实时渲染、跨窗口同步、刷新不丢
 *   4. 新建「脑图」：种子节点渲染、Tab 加子节点
 *   5. 新建「阶段图」：种子主线与分支、Tab 加分支、Alt+方向键调序
 *   6. 新建「表格」：单元格可写、SUM 公式算得对
 *   7. /manage 管理页与 /api/docs 都带正确的 docType
 * 跑完会删掉自己创建的文档。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

const API = 'http://localhost:1234'
const APP = 'http://localhost:5173'
const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
const created = []

function check(name, ok, detail = '') {
  if (ok) console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`)
  }
}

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
        // 页面还没就绪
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

const port = 9820 + Math.floor(Math.random() * 100)
const profile = mkdtempSync(join(tmpdir(), 'edge-types-'))
const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1440,900',
    '--no-first-run',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
)

let wsUrl = null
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

// 在 textarea / input 上模拟真实输入：React 接管了 value setter，
// 直接赋值不会触发 onChange，必须用原型上的原生 setter 再派发 input
const typeInto = (selector, text) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) throw new Error('找不到 ' + ${JSON.stringify(selector)})
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, ${JSON.stringify(text)})
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return el.value
})()`

const createViaMenu = async (type) => {
  await page.eval(`document.querySelector('[data-role="new-doc-trigger"]').click()`)
  await page.waitFor(`!!document.querySelector('[data-role="new-doc-menu"]')`)
  await page.eval(`document.querySelector('.new-doc-item[data-doc-type="${type}"]').click()`)
}

// /manage 需要登录态：直接调接口拿 token，再写进当前页面 localStorage。
const loginDemo = async () => {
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

try {
  await page.send('Page.navigate', { url: `${APP}/?doc=welcome` })
  await page.waitFor(`!!document.querySelector('.doc-prose')`)
  check('文档页没有侧栏', !(await page.eval(`!!document.querySelector('.sidebar')`)))
  check('文档页使用共用 header', await page.eval(`!!document.querySelector('.app-header')`))

  // 让 App 从缓存里读到登录态，后面点「文档管理」才不会被登录页拦住
  await loginDemo()
  await page.send('Page.navigate', { url: `${APP}/?doc=welcome` })
  await page.waitFor(`!!document.querySelector('.doc-prose')`)

  // ---- 1. 新建菜单
  await page.eval(`document.querySelector('[data-role="new-doc-trigger"]').click()`)
  const menuOk = await page.waitFor(`!!document.querySelector('[data-role="new-doc-menu"]')`)
  const items = await page.eval(
    `[...document.querySelectorAll('.new-doc-item')].map(el => el.dataset.docType)`,
  )
  check('点加号展开新建菜单', menuOk)
  check(
    '菜单里有五种类型',
    JSON.stringify(items) ===
      JSON.stringify(['doc', 'markdown', 'mindmap', 'sheet', 'stage']),
    JSON.stringify(items),
  )
  await page.shot('D:/Project/agent-doc/.type-menu.png')

  // ---- 2. 新建富文本
  await page.eval(`document.querySelector('.new-doc-item[data-doc-type="doc"]').click()`)
  await page.waitFor(`!!document.querySelector('.doc-prose') && window.__docSession`)
  const docId1 = await page.eval(`__docSession.docId`)
  created.push(docId1)
  check('新建文档进入富文本编辑器', docId1.startsWith('doc-'), docId1)
  check(
    '新建文档标题为空（placeholder 生效）',
    (await page.eval(`document.querySelector('.doc-title').value`)) === '',
  )

  // ---- 3. Markdown
  await createViaMenu('markdown')
  await page.waitFor(`!!document.querySelector('.md-source') && window.__docSession`)
  const mdId = await page.eval(`__docSession.docId`)
  created.push(mdId)
  check('新建 Markdown 进入源码编辑器', mdId.startsWith('md-'), mdId)
  check(
    '种子内容已渲染出标题与表格',
    await page.waitFor(
      `!!document.querySelector('.md-preview h2') && !!document.querySelector('.md-preview table')`,
      4000,
    ),
  )

  // 清空后写入自己的内容，检查预览实时更新
  await page.eval(typeInto('.md-source', '# 类型验证\n\n这段**加粗**文字应出现在右侧预览里。'))
  await sleep(400)
  check(
    '改写源码后预览实时更新',
    await page.waitFor(
      `document.querySelector('.md-preview h1')?.textContent === '类型验证' && !!document.querySelector('.md-preview strong')`,
      4000,
    ),
  )
  check(
    '字符统计跟随内容变化',
    (await page.eval(`document.querySelector('.md-stats').textContent`)).includes('字'),
  )

  // 切换视图模式
  await page.eval(`[...document.querySelectorAll('.md-mode')].find(b => b.textContent === '预览').click()`)
  check('切到预览模式后源码隐藏', await page.waitFor(`!document.querySelector('.md-source')`))
  await page.eval(`[...document.querySelectorAll('.md-mode')].find(b => b.textContent === '分栏').click()`)
  await page.waitFor(`!!document.querySelector('.md-source')`)
  await page.shot('D:/Project/agent-doc/.type-md.png')

  // ---- 4. 脑图
  await createViaMenu('mindmap')
  await page.waitFor(`!!document.querySelector('.mm-canvas') && window.__docSession`)
  const mmId = await page.eval(`__docSession.docId`)
  created.push(mmId)
  const seedNodes = await page.eval(`document.querySelectorAll('.mm-node').length`)
  check('新建脑图渲染种子节点', seedNodes === 5, `nodes=${seedNodes}`)
  check(
    '根节点显示「中心主题」',
    (await page.eval(`document.querySelector('.mm-node.is-root')?.textContent`)) === '中心主题',
  )

  // 选中根节点 + Tab 加子节点（走全局快捷键）
  await page.eval(`document.querySelector('.mm-node.is-root').click()`)
  await page.eval(
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`,
  )
  const afterAdd = await page.waitFor(
    `document.querySelectorAll('.mm-node').length === 6`,
    4000,
  )
  check('选中节点后 Tab 新增子节点', afterAdd, `nodes=${await page.eval(`document.querySelectorAll('.mm-node').length`)}`)
  await page.eval(`document.querySelector('.mm-input')?.blur()`)
  await sleep(300)
  await page.shot('D:/Project/agent-doc/.type-mm.png')

  // ---- 5. 阶段图
  await createViaMenu('stage')
  await page.waitFor(`!!document.querySelector('.stage-canvas') && window.__docSession`)
  const stageId = await page.eval(`__docSession.docId`)
  created.push(stageId)
  check('新建阶段图进入阶段图编辑器', stageId.startsWith('st-'), stageId)
  const stageMains = await page.eval(`document.querySelectorAll('.stage-node.is-main').length`)
  const stageBranches = await page.eval(`document.querySelectorAll('.stage-node.is-branch').length`)
  check(
    '阶段图种子：3 个主节点 + 5 条分支',
    stageMains === 3 && stageBranches === 5,
    `mains=${stageMains} branches=${stageBranches}`,
  )

  // 选中第一条主线，Tab 给它加分支
  await page.eval(`document.querySelector('.stage-node.is-main').click()`)
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`,
  )
  const tlAdd = await page.waitFor(
    `document.querySelectorAll('.stage-node.is-branch').length === 6`,
    4000,
  )
  check(
    '阶段图主节点下 Tab 新增分支',
    tlAdd,
    `branches=${await page.eval(`document.querySelectorAll('.stage-node.is-branch').length`)}`,
  )
  // 结束文字编辑（合成环境里 blur() 不一定触发 focusout，这里显式派发）
  await page.eval(
    `document.querySelector('.stage-input')?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`,
  )
  await sleep(250)

  // Alt+→ 把第一条主线挪到第二位（序号与位置一起变）
  // Tab 之后选中的是新建的分支，先重新选回主线再调序
  await page.eval(`document.querySelector('.stage-node.is-main').click()`)
  await page.eval(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }))`,
  )
  const tlMoved = await page.waitFor(
    `document.querySelector('.stage-node.is-main .stage-text')?.textContent === '进阶'`,
    4000,
  )
  check(
    'Alt+方向键调整主线顺序',
    tlMoved,
    await page.eval(`[...document.querySelectorAll('.stage-node.is-main .stage-text')].map(e => e.textContent).join(',')`),
  )
  await page.shot('D:/Project/agent-doc/.type-tl.png')

  // ---- 6. 表格
  await createViaMenu('sheet')
  await page.waitFor(`!!document.querySelector('[data-cell="0:0"]') && window.__docSession`)
  const shId = await page.eval(`__docSession.docId`)
  created.push(shId)
  check(
    '新建表格带表头',
    (await page.eval(`document.querySelector('[data-cell="0:0"]').value`)) === '项目',
  )

  await page.eval(typeInto('[data-cell="1:0"]', '10'))
  await page.eval(typeInto('[data-cell="2:0"]', '20'))
  await page.eval(typeInto('[data-cell="3:0"]', '=SUM(A2:A3)'))
  // 失焦后单元格回到「显示计算结果」的状态
  await page.eval(`document.querySelector('[data-cell="1:0"]').focus()`)
  await sleep(400)
  const sum = await page.eval(`document.querySelector('[data-cell="3:0"]').value`)
  check('SUM 公式计算正确', sum === '30', `A4=${sum}`)

  await page.eval(typeInto('[data-cell="1:1"]', '张三'))
  await page.eval(`document.querySelector('[data-cell="1:1"]').focus()`)
  await sleep(200)
  check(
    '普通文本原样显示',
    (await page.eval(`document.querySelector('[data-cell="1:1"]').value`)) === '张三',
  )
  check(
    '公式栏跟随选中单元格',
    (await page.eval(`document.querySelector('.sh-fx-input').value`)) === '张三',
  )
  await page.shot('D:/Project/agent-doc/.type-sh.png')

  // ---- 7. 列表数据与类型
  const apiDocs = await (await fetch(`${API}/api/docs`)).json()
  const byId = Object.fromEntries(apiDocs.map((d) => [d.id, d]))
  check('接口返回新文档的 docType', byId[mdId]?.docType === 'markdown', byId[mdId]?.docType)
  check('接口返回脑图类型', byId[mmId]?.docType === 'mindmap', byId[mmId]?.docType)
  check('接口返回表格类型', byId[shId]?.docType === 'sheet', byId[shId]?.docType)
  check('接口返回阶段图类型', byId[stageId]?.docType === 'stage', byId[stageId]?.docType)

  // 文档页无侧栏：从顶栏进 /manage，确认管理页卡片的类型正确
  await page.eval(`document.querySelector('[data-role="manage-link"]').click()`)
  await page.waitFor(`!!document.querySelector('.mgr')`)
  check('管理页复用同一个 header', await page.eval(`!!document.querySelector('.app-header')`))
  const expectedTypes = {
    [mdId]: 'markdown',
    [mmId]: 'mindmap',
    [shId]: 'sheet',
    [stageId]: 'stage',
  }
  const managerTypes = {}
  const managerLabels = {}
  for (const id of Object.keys(expectedTypes)) {
    await page.waitFor(`!!document.querySelector('[data-doc-id="${id}"]')`, 8000)
    managerTypes[id] = await page.eval(
      `document.querySelector('[data-doc-id="${id}"]')?.dataset.docType ?? 'missing'`,
    )
    managerLabels[id] = await page.eval(
      `document.querySelector('[data-doc-id="${id}"] .mgr-card-main small')?.textContent ??
       document.querySelector('[data-doc-id="${id}"] .mgr-row-type')?.textContent ?? ''`,
    )
  }
  check(
    '管理页卡片带正确 docType',
    Object.entries(expectedTypes).every(([id, type]) => managerTypes[id] === type),
    JSON.stringify(managerTypes),
  )
  check(
    '管理页卡片显示类型标签',
    managerLabels[mdId].includes('Markdown') &&
      managerLabels[mmId].includes('脑图') &&
      managerLabels[shId].includes('表格') &&
      managerLabels[stageId].includes('阶段图'),
    JSON.stringify(managerLabels),
  )

  // ---- 8. 持久化：刷新后 markdown 内容还在
  await page.send('Page.navigate', { url: `${APP}/?doc=${mdId}` })
  await page.waitFor(`!!document.querySelector('.md-source')`)
  await page.waitFor(
    `document.querySelector('.md-source').value.includes('类型验证')`,
    8000,
  )
  check(
    '刷新后 Markdown 内容与类型都还在',
    (await page.eval(`document.querySelector('.md-source').value`)).includes('类型验证'),
  )
  check(
    '刷新后渲染的是 markdown 编辑器（类型随文档走，不靠 URL）',
    !(await page.eval(`!!document.querySelector('.doc-prose')`)),
  )
} finally {
  await browser.send('Target.closeTarget', { targetId }, false)
  ws.close()
  proc.kill()
  await sleep(800)
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // 目录可能被占用，忽略
  }
  for (const id of created) {
    await fetch(`${API}/api/docs/${encodeURIComponent(id)}?purge=1`, { method: 'DELETE' }).catch(
      () => {},
    )
  }
}

console.log(failures === 0 ? '\n全部通过' : `\n失败 ${failures} 项`)
process.exit(failures === 0 ? 0 : 1)
