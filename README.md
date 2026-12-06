# agent-doc

类飞书协同文档的**最小可跑实现**：React + TypeScript 前端，配合一个手写的 Yjs WebSocket 房间服务。打开两个浏览器标签页即可模拟两个人同时编辑，内容通过 CRDT 实时合并并落盘为快照。

项目带一套本地演示用的**登录与文档管理模块**：账号密码经 scrypt 加盐哈希，登录后可用文件夹整理文档；带 `?doc=` 的链接仍可免登录直接打开文档。当前定位是本地开发 / 演示骨架，不适合直接公网部署。

## 功能一览

- **五种文档类型**：富文本（doc）、Markdown（源码 / 预览并排）、脑图（mindmap）、表格（sheet）、阶段图（stage）。类型写入文档自身的 `meta`，分享链接或刷新都不会串类型。
- **实时协作**：多人同时编辑同一篇文档，实时同步内容、光标与在线成员；并发修改由 CRDT 收敛。
- **文档管理**：独立路由 `/manage`（无侧栏、内容限宽居中），登录后可用；卡片 / 列表两种视图、搜索、文件夹嵌套、新建、重命名、移动、拖拽排序、移入回收站；标题右侧的「回收站」入口可查看已删文档，并就地恢复或彻底删除。
- **编辑体验**：选中文字浮出气泡格式工具；顶栏「Aa 格式」面板提供完整排版命令；富文本带左侧悬浮大纲与滚动高亮；脑图与阶段图共用画布视图（滚轮缩放、拖拽平移、自动居中）。
- **AI 助手（P1）**：富文本里输入 `/` 呼出写作命令菜单（续写 / 改写 / 缩短 / 扩写 / 调整语气 / 总结）；文档右下角悬浮按钮可打开右侧对话面板。当前回复由本地模拟流式产出，不调用外部模型，未登录用户不可用。
- **元信息与持久化**：标题、创建人 / 时间、修改人 / 时间都存在 Y.Doc 里随协同同步；服务端按房间防抖写全量 Yjs 快照，冷启动自动还原。
- **软删除**：删除先移入回收站，可恢复；回收站里可彻底删除，有人在线时拒绝彻底删除（HTTP 409）。

> 顶栏的「分享」目前只是界面占位，没有实现分享链接或权限 ACL。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端框架 | React 18、TypeScript（strict）、Vite 5 |
| 富文本编辑 | Tiptap 2 / ProseMirror（StarterKit + Collaboration + CollaborationCursor） |
| 协同内核 | Yjs、y-prosemirror、y-websocket 客户端协议 |
| 服务端 | Node.js、tsx、`ws`、`y-protocols`、`lib0`，手写 MSG_SYNC / MSG_AWARENESS 协议 |
| 进程编排 | 根目录 `concurrently`，一条命令并行启动前后端 |
| 验证 | 原生 `node` 脚本：协议冒烟测试 + headless Edge CDP 端到端回归 |

开发与验证环境使用 Node.js 22 / 24（当前环境 `node v24.21.0`、`npm 11.19.0`），建议 Node.js 18+。

## 架构与数据流

1. **房间模型**：每个文档 id 对应服务端的一个房间（`Y.Doc` + `Awareness` + 连接集合）。URL `?doc=<id>` 决定当前房间；切换文档走 `pushState` + `switchDoc()`，销毁旧 `WebsocketProvider` / `Y.Doc` 后新建会话，不整页刷新。
2. **同步协议**：客户端 `WebsocketProvider` 连到 `ws://<host>:1234/<docId>`。服务端用 `y-protocols/sync` 完成 sync step1 / step2 握手，后续 update 广播给房间内其他连接（不回给发送者）；awareness 光标 / 在线状态走独立消息类型转发。
3. **持久化**：房间收到 update 后 400ms 防抖，把整份 `Y.encodeStateAsUpdate(doc)` 写入 `server/data/<encodeURIComponent(docId)>.bin`。冷启动时若文件存在则应用该 update 还原。`server/data/` 被 `.gitignore` 忽略，删除它等于删除所有文档。
4. **存活检测**：服务端默认每 20s 发一次 ping，连续两轮无 pong 就 `terminate()`；`close` 事件里清理该连接留下的 awareness 状态，避免幽灵光标。
5. **元信息**：`meta` 是一张 `Y.Map`，保存 `title`、`docType`、`createdBy/Color/At`、`updatedAt/By`、`deletedAt/By`，以及文档管理用的 `ownerId` / `folderId`。修改时间由客户端 1.2s 防抖写入，切文档前先 `flushMetaWrite()`；写入使用特殊 origin，避免远端同步或元信息自身再次触发修改时间。
6. **删除机制**：软删除只是改 meta，在线端实时看到横幅；彻底删除会清掉防抖定时器、断开连接、删除快照并销毁房间，随后设置 30s 墓碑拒绝重连（关闭码 4004），防止垂死客户端把空文档复活。
7. **各类型的数据布局**：
   - 富文本：Tiptap 绑定的 `XmlFragment`；
   - Markdown：`Y.Text('markdown')`；
   - 脑图：`Y.Map('mindmap')`，`id → {text, parent, order}`，root 隐藏；
   - 表格：`Y.Map('sheet-cells')` 存 `r:c → 值`，`Y.Map('sheet-shape')` 存行列数；
   - 阶段图：`Y.Map('stage')`，结构与脑图同构（root 下是主轴上的主节点，主节点下是分支）。
   平铺 `Y.Map` 是为了让并发修改各自合并，而不是整棵树 / 整张表互相覆盖。
8. **账号与文件夹**：账号存 `server/data/users.json`（scrypt 加盐哈希，不存明文），会话 token 存 `sessions.json`，文件夹树存 `folders.json`，拖拽排序存在 `orders.json`。带 token 的 `/api/docs` 只返回自己的文档和老的无主文档；不带 token 的旧调用方仍返回全部，保证既有测试脚本可用。文档归属与所在文件夹写在 Y.Doc meta 里，随快照一起持久化。
9. **AI 层（P1）**：入口与 UI 在客户端（`ai/mock.ts` + `components/ai/*`），生成内容只在本地流式预览，用户点「应用」才一次性写入 Y.Doc（不逐 token 写 CRDT）。模型调用预留了 `mockReply` / `mockChat` / `streamMock` 三个函数位，接入真实 provider 时替换实现即可，UI 不变。

## 目录结构

```text
agent-doc/
├── package.json                # 根脚本：dev / dev:server / dev:client / build / setup
├── package-lock.json
├── .gitignore                  # 忽略 node_modules、dist、server/data、日志、.env / .env.local
├── client/                     # 前端（Vite + React + TS）
│   ├── index.html
│   ├── vite.config.ts          # dev server 端口 5173（strictPort: false）
│   ├── tsconfig.json
│   └── src/
│       ├── main.tsx            # 入口；刻意不启用 StrictMode（见「注意事项」）
│       ├── App.tsx             # 顶层门禁：登录页 / 工作区
│       ├── router.ts           # /manage 与 /?doc= 两条轻量路由
│       ├── Workspace.tsx       # 页面装配、SPA 切文档、面包屑、AI 面板与大纲的协同
│       ├── auth.ts             # token 与登录 / 注册 / 登出 / 改昵称
│       ├── avatar.ts           # 头像占位取名字第一个字
│       ├── manage.ts           # 文件夹、文档归属 / 移动 / 重命名 / 拖拽排序请求
│       ├── collab.ts           # Y.Doc / WebsocketProvider 单例；切换 / 新建会话
│       ├── meta.ts             # 文档元信息读写、修改时间防抖
│       ├── doctypes.ts         # 五种类型定义、新建 id 前缀、初始内容 seed
│       ├── doclist.ts          # /api/docs 轮询、删除 / 恢复 / 彻底删除、变更广播
│       ├── markdown.ts         # 轻量 Markdown 渲染（先转义，不支持 raw HTML）
│       ├── styles.css          # 全局样式（按页面区块分区）
│       ├── ai/
│       │   └── mock.ts         # P1 本地模拟模型：写作命令、文本变换、流式输出
│       └── components/
│           ├── AppHeader.tsx            # 文档页 / 管理页共用顶栏
│           ├── LoginPage.tsx            # 登录 / 注册
│           ├── DocManager.tsx           # 文档管理页（卡片 / 列表 / 拖拽排序）
│           ├── ProfileSettingsDialog.tsx
│           ├── Collaborators.tsx、StatusBadge.tsx
│           ├── TitleInput.tsx、MetaLine.tsx、NewDocMenu.tsx、DocTypeIcon.tsx
│           ├── Editor.tsx、Outline.tsx、ConfirmDialog.tsx
│           ├── Toolbar.tsx              # 气泡工具条 + 顶栏格式面板
│           ├── canvasView.tsx           # 脑图 / 阶段图共用的缩放平移画布
│           ├── ai/
│           │   ├── SlashMenu.tsx        # 斜杠菜单 + 生成预览卡片
│           │   ├── AgentDock.tsx        # 右侧对话面板
│           │   └── AgentFab.tsx         # 右下角悬浮入口
│           └── editors/
│               ├── MarkdownEditor.tsx
│               ├── MindmapEditor.tsx
│               ├── SheetEditor.tsx
│               └── StageEditor.tsx
├── server/                     # 协同服务端
│   ├── package.json            # dev / smoke / test:* 脚本
│   ├── tsconfig.json
│   ├── src/index.ts            # HTTP API、WebSocket 房间、落盘、心跳、回收站、类型迁移
│   ├── src/accounts.ts         # 账号 / 会话持久化与密码哈希
│   ├── scripts/                # smoke.js、trash.mjs、format.mjs、doc-types.mjs、
│   │                           # outline-cursor.mjs、bubble-spa.mjs
│   └── data/                   # 快照 <encodedDocId>.bin + users/sessions/folders/orders.json（被 git 忽略）
├── node_modules/               # 根目录依赖（concurrently）
└── client/dist/                # npm run build 的产物，可删除后重新生成
```

## 运行

### 前置条件

- Node.js 18+ 与 npm；端口 **5173**（前端）和 **1234**（服务端）未被占用。
- 端到端回归脚本额外需要 Windows 上的 Microsoft Edge（脚本里硬编码了 Edge 的安装路径）。

### 安装依赖

```bash
npm run setup
```

等价于依次执行根目录、`client/`、`server/` 的 `npm install`。

### 启动开发环境

```bash
npm run dev
```

`concurrently` 会同时启动：

- 服务端：`tsx watch src/index.ts`，监听 `ws://localhost:1234`，并挂 HTTP API；
- 前端：Vite dev server，默认 <http://localhost:5173/>。

也可以分别开两个终端：

```bash
npm run dev:server
npm run dev:client
```

### 访问

- <http://localhost:5173/> 会自动收敛到 <http://localhost:5173/manage>：未登录显示登录页，登录后进入**文档管理**。测试账号 `demo` / `demo123` 标注在登录表单底部，也可以「立即注册」自建账号。
- <http://localhost:5173/?doc=welcome> 可跳过登录，以访客身份直接打开文档（默认文档 id 是 `welcome`）。复制到第二个标签页即可看到两个「访客 N」头像并验证实时同步；身份存在 `sessionStorage`，所以同浏览器的不同标签页是不同的人。
- 文档页 / 管理页的「新建」菜单里可创建五种类型的文档，新 id 前缀分别为 `doc-` / `md-` / `mm-` / `sh-` / `st-`。

### 构建与预览

```bash
npm run build                    # tsc --noEmit && vite build，输出到 client/dist
npm --prefix client run preview  # 本地预览构建产物
```

## 使用说明

- **文档管理**：登录后进入独立页面，默认卡片视图，右上角可切列表视图并搜索；`＋ 文件夹` 支持嵌套，`＋ 新建文档` 选类型后直接打开；卡片悬停出现重命名 / 移动 / 删除，卡片可拖拽排序（顺序按「用户 + 文件夹」保存在服务端 `orders.json`）。
- **富文本**：选中文字浮出格式工具；无选区时用顶栏「Aa 格式」面板；H1–H3 会出现在左侧悬浮大纲里，点击可跳转。
- **Markdown**：左侧源码、右侧预览实时渲染；分栏 / 源码 / 预览三种模式存在本地。
- **脑图**：`Tab` 加子节点、`Enter` 加同级、`F2` 改文字、`Delete` / `Backspace` 删除，双击也可编辑；滚轮缩放、空白处拖拽平移。
- **阶段图**：主节点沿水平轴排开，相邻主节点的分支一上一下错开；每个主节点垂直伸出一条主干，分支以短枝挂在主干上。快捷键与脑图一致。
- **表格**：单元格可写，支持 `=SUM(A2:A3)` 这类区间公式与四则运算；聚焦显示公式、失焦显示结果。
- **删除 / 恢复**：删除先进回收站，管理页的「回收站」里可恢复或彻底删除；有人正在编辑时彻底删除会被拒绝。

### AI 助手（P1）

- **斜杠菜单**：在富文本里输入 `/`（行首、空格后或中文后均可）呼出菜单，继续输入可按名称 / 关键词过滤；↑↓ 选择、Enter 执行、Esc 关闭。生成期间只显示浮层预览卡片，点「应用」才写入文档（替换当前段落或插入光标处），另有「重试 / 丢弃」。
- **对话面板**：右下角悬浮按钮打开右侧 380px 面板，可切换「参考：本段 / 全文 / 仅提问」，Enter 发送、Shift+Enter 换行，流式期间可停止；面板打开时正文列收窄、大纲自动隐藏。
- **限制**：两个入口都只对已登录用户开放；当前回复来自 `client/src/ai/mock.ts` 的本地模拟（界面上有「本地模拟」标签），不联网、不写入文档。接真实模型时替换该文件的三个导出函数，并在面板/卡片里把模拟流换成 `POST /api/agent/runs` + SSE 即可。

## HTTP API

服务端默认 `http://localhost:1234`，开发期返回带 `Access-Control-Allow-Origin: *` 的 JSON。需要登录的接口在请求头带 `Authorization: Bearer <token>`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/auth/register` | 注册 `{username, password, displayName}`，返回 `{token, user}` |
| `POST` | `/api/auth/login` | 登录 `{username, password}`，返回 `{token, user}` |
| `POST` | `/api/auth/logout` | 使当前 token 失效 |
| `GET` | `/api/auth/me` | 当前用户信息，未登录返回 401 |
| `PATCH` | `/api/auth/profile` | 修改昵称 `{displayName}` |
| `GET` | `/api/folders` | 当前用户的文件夹树（带 `docCount`） |
| `POST` | `/api/folders` | 新建文件夹 `{name, parentId}`，`parentId: null` 表示根目录 |
| `PATCH` | `/api/folders/:id` | 重命名 / 移动文件夹 `{name?, parentId?}` |
| `DELETE` | `/api/folders/:id` | 删除空文件夹；非空返回 `409 {"error":"not-empty"}` |
| `POST` | `/api/docs/:id/claim` | 认领文档归属并放进文件夹 `{folderId}` |
| `POST` | `/api/docs/:id/move` | 移动文档到文件夹 `{folderId}` |
| `POST` | `/api/docs/:id/rename` | 重命名文档 `{title}` |
| `POST` | `/api/docs/reorder` | 覆盖保存某文件夹下的文档顺序 `{folderId, ids}` |
| `GET` | `/api/docs` | 我的空间文档列表（按 `updatedAt` / `createdAt` 倒序） |
| `GET` | `/api/docs?trash=1` | 回收站列表（按 `deletedAt` 倒序） |
| `GET` | `/api/docs?folder=<id\|root>` | 指定文件夹内的文档（需要登录） |
| `DELETE` | `/api/docs/:id?by=<名字>` | 软删除（移入回收站） |
| `POST` | `/api/docs/:id/restore` | 从回收站恢复 |
| `DELETE` | `/api/docs/:id?purge=1` | 彻底删除；房间有连接时返回 `409 {"error":"online"}` |
| `GET` | `/health` | 健康检查与各房间连接数 |
| `OPTIONS` | 任意上述路径 | CORS 预检，返回 204 |

文档不存在时相关接口返回 404。新建文档不需要创建接口：客户端连上不存在的房间即创建，初始内容通过同一条 CRDT 通道写入；管理页新建后再调用 `claim` 记录归属。

## 环境变量

| 变量 | 所属 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `PORT` | server | `1234` | HTTP + WebSocket 监听端口 |
| `HEARTBEAT_MS` | server | `20000` | ping 心跳间隔，两轮无响应断开 |
| `WS_URL` | `smoke.js` | `ws://localhost:1234` | 冒烟测试连接地址 |
| `VITE_WS_URL` | client | 由当前页面 host 推导 `:1234` | WebSocket 基础地址（不含房间名） |
| `VITE_API_URL` | client | 由当前页面 host 推导 `:1234` | REST API 基础地址 |

前端变量可写在 `client/.env.local`（已被 `.gitignore` 忽略），修改后需重启 Vite dev server。

## 测试

所有命令从项目根目录执行，均需要服务端已启动；除 `smoke` 外还需要前端在 5173 端口运行：

```bash
npm --prefix server run smoke         # 协议冒烟：两个裸客户端双向同步（仅需服务端）
npm --prefix server run test:outline  # A 的光标停在标题里，B 的大纲不混入用户名
npm --prefix server run test:trash    # 回收站：软删 / 恢复 / 在线拒删 / 彻底删除 / 墓碑
npm --prefix server run test:format   # 格式面板与气泡工具条
npm --prefix server run test:types    # 五种文档类型与新建流程
npm --prefix server run test:spa      # SPA 切换后气泡 / 大纲 / 编辑器仍可用
```

这些脚本用 headless Edge + CDP 驱动真实页面，自己创建临时文档并在结束时清理。`test:format` 和 `test:types` 会向项目根目录写调试截图 `.fmt-*.png` / `.type-*.png`；这些截图只是验证产物，不参与运行，可随时删除（重新运行测试会再生成）。

如果脚本中途崩溃，临时文档可能残留在 `server/data/` 中；确认无人使用后删除对应 `.bin` 文件即可（建议先停掉服务端）。

## CI / 手动打包

仓库带三个 GitHub Actions 工作流，都在 `ubuntu-latest` + Node 22 上跑：

- `.github/workflows/ci.yml`：推送到 `main`、任意 PR、手动触发时执行「三处 `npm ci` → `npm run build`（tsc + vite）→ 服务端 `tsc --noEmit` → 启动服务端跑 `smoke` 协议冒烟」，并上传 `client/dist` 作为 artifact。浏览器端的 `test:*` 脚本依赖 Windows + Edge 且写死了 5173 端口，不进 CI。
- `.github/workflows/release.yml`：只在 Actions 页面手动触发，构建后把「`client/dist` + `server/src` + `server/scripts` + 服务端 `package*.json` / `tsconfig.json`」打成 `agent-doc-<sha>.tar.gz`，作为 artifact 保留 30 天。可填 `api_url` / `ws_url` 把后端地址在构建期注入前端；留空则前端按当前页面 host 推 `:1234`。

下载产物后的启动方式（`server/data/` 不随产物分发，首次启动自动创建）：

```bash
mkdir -p agent-doc
tar -xzf agent-doc-<sha>.tar.gz -C agent-doc
cd agent-doc/server
npm ci
PORT=1234 npm start
```

`client/dist` 交给任意静态服务器即可；前后端不同源时，用 `api_url` / `ws_url` 重新打包，并在网关把 `/api` 与 WebSocket 反代到后端。

## 部署到 GitHub Pages

仓库带 `.github/workflows/pages.yml`：推送到 `main`（或手动触发）就构建 `client/dist` 并发布到 Pages。

> **首次启用要手动改一次来源**：Settings → Pages → Build and deployment → Source 选 **GitHub Actions**。
> 若保持「Deploy from a branch / `main` / root」，GitHub 会发布仓库根目录，用 Jekyll 把 `README.md` 渲染成首页——访问到的就是 README，而不是应用。

工作流要点：

- 用 `actions/configure-pages` 输出的 `base_path` 作为 Vite 的 `--base`：项目站点挂在 `/<repo>/` 子路径下，`base` 对不上会让 JS / CSS 全部 404；
- 构建后把 `index.html` 复制成 `404.html`，这样直接访问 `/<repo>/manage` 这类前端路由不会停在 404 页；
- 发布产物只有前端静态文件，地址形如 `https://<user>.github.io/<repo>/`，不包含 Node 后端。

后端还没部署时页面能打开，但登录、文档列表与协同会连不上：前端默认连「当前主机 `:1234`」，而 Pages 上没有这个服务。等后端就绪后，在 **Settings → Secrets and variables → Actions → Variables** 添加：

| 变量 | 示例 | 说明 |
| --- | --- | --- |
| `VITE_API_URL` | `https://api.example.com` | REST API 前缀，结尾不要带斜杠 |
| `VITE_WS_URL` | `wss://api.example.com` | WebSocket 前缀；Pages 是 HTTPS，必须用 `wss://` |

保存后重新运行「部署到 GitHub Pages」，或在 `main` 上再推一次提交即可生效。服务端已返回 `access-control-allow-origin: *`，前后端跨源不需要额外改代码。

## 注意事项

- **不要启用 React StrictMode**：`client/src/main.tsx` 刻意不使用它。StrictMode 双执行 effect 会让两个 ProseMirror `EditorView` 绑定同一个 `Y.Doc`，症状是输入内容出现两遍。
- **端口固定**：端到端脚本把 5173 / 1234 写死在代码里；如果 Vite 因端口占用自动换端口，测试会连不上，需先释放 5173。
- **端到端脚本是 Windows + Edge 专用**：`EDGE` 路径与部分临时目录写死在脚本中；其他系统需自行修改路径。
- **自引用依赖**：`client/package.json` 和 `server/package.json` 中声明了 `"agent-doc": "file:.."`，但源码没有 import 这个包。它会在各自 `node_modules` 里生成指向项目根目录的软链接，可能让 ripgrep 等工具报「文件系统循环」。确认不需要后可删除这两行并重新 `npm install`。
- **鉴权边界**：HTTP 管理接口有 token 校验，但 WebSocket 房间本身仍不鉴权——知道文档 id 就能加入协同；AI 入口只按登录态显示，服务端尚无模型调用与配额。公网部署需要 HTTPS、正式会话方案与房间权限控制。
- **快照不可手工编辑**：`server/data/*.bin` 是 Yjs 二进制 update；直接修改或删除会导致文档损坏 / 丢失。备份时请在停止服务端后整体复制该目录。
