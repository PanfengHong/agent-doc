import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import {
  getSession,
  openNewDoc,
  readDocId,
  switchDoc,
  type CollabSession,
} from './collab'
import { newDocId, docTypeInfo, type DocType } from './doctypes'
import { NewDocMenu } from './components/NewDocMenu'
import { StatusBadge } from './components/StatusBadge'
import { Collaborators } from './components/Collaborators'
import { TitleInput } from './components/TitleInput'
import { MetaLine } from './components/MetaLine'
import { RichDocEditor } from './components/Editor'
import { Outline } from './components/Outline'
import { BubbleFormatBar, FormatMenu } from './components/Toolbar'
import { MarkdownEditor } from './components/editors/MarkdownEditor'
import { MindmapEditor } from './components/editors/MindmapEditor'
import { SheetEditor } from './components/editors/SheetEditor'
import { StageEditor } from './components/editors/StageEditor'
import { AgentDock, type AiScope } from './components/ai/AgentDock'
import { AgentFab } from './components/ai/AgentFab'
import { SlashMenu } from './components/ai/SlashMenu'
import { notifyDocsChanged, restoreDoc } from './doclist'
import { useDocMeta } from './meta'
import type { User } from './auth'
import { claimDoc, folderPath, listFolders, type Folder } from './manage'
import { AppHeader } from './components/AppHeader'
import { DocManager } from './components/DocManager'
import { goDoc, goManage, isManageRoute } from './router'

const OUTLINE_KEY = 'agent-doc:outline'

export type View = 'doc' | 'manager'

interface Props {
  user: User | null
  view: View
  onViewChange: (view: View) => void
  onLogin: () => void
  onLogout: () => void
  onUserUpdate: (user: User) => void
}

export function Workspace({
  user,
  view,
  onViewChange,
  onLogin,
  onLogout,
  onUserUpdate,
}: Props) {
  // 会话放进 state：切换文档 = 换一个 session，而不是让浏览器整页跳转
  const [session, setSession] = useState<CollabSession>(() => getSession())
  const canvasRef = useRef<HTMLDivElement>(null)
  const docMeta = useDocMeta(session)
  const docType = docMeta.docType
  // 管理页停在哪个文件夹由这一层保管：文档页的面包屑要能把人送回同一个位置
  const [managerFolderId, setManagerFolderId] = useState<string | null>(null)
  // 文档所在文件夹的完整路径（文件夹表只有登录后才拿得到）
  const [folders, setFolders] = useState<Folder[]>([])
  /**
   * 编辑器实例连同它所属的文档一起登记。
   *
   * 不能只存裸 editor：切换文档时旧 RichDocEditor 卸载、新实例挂载，
   * 子组件的 onReady effect 先于父组件的任何 effect 执行——如果父层
   * 还有「key 变了先清成 null」的 effect，就会把刚上报的新实例覆盖掉，
   * 表现为切换文档后气泡工具栏和大纲永久失灵。这里改成派生：entry 里
   * 记着 docId/docType，与当前会话不匹配时视为 null，谁也不用清理谁。
   */
  const [editorEntry, setEditorEntry] = useState<{
    editor: Editor
    docId: string
    docType: DocType
  } | null>(null)
  const editor =
    editorEntry &&
    editorEntry.docId === session.docId &&
    editorEntry.docType === docType
      ? editorEntry.editor
      : null
  const typeInfo = docTypeInfo(docType)

  /** AI 面板取上下文：选区 / 全文 / 不带；其它文档类型暂时只带标题 */
  const aiContext = useCallback(
    (scope: AiScope) => {
      if (scope === 'none' || !editor || docType !== 'doc') return ''
      if (scope === 'selection') {
        const { from, to, empty } = editor.state.selection
        if (!empty) return editor.state.doc.textBetween(from, to, '\n')
        // 没选中就取光标所在段落，和 chip 上的「本段」对得上
        const $from = editor.state.selection.$from
        return $from.parent.isTextblock ? $from.parent.textContent : ''
      }
      return editor.getText().slice(0, 4000)
    },
    [docType, editor],
  )

  const selectDoc = useCallback(
    (id: string) => {
      const next = id.trim() || 'welcome'
      goDoc(next)
      if (next === session.docId) return
      setSession(switchDoc(next))
    },
    [session.docId],
  )

  // 新建：先定类型再建文档——类型决定用哪套编辑器，建完再改要迁移数据
  const createDoc = useCallback(
    (type: DocType, folderId: string | null = null) => {
      const id = newDocId(type)
      goDoc(id)
      setSession(openNewDoc(id, type))
      notifyDocsChanged()
      if (folderId) {
        // 归属写进 Y.Doc meta：文档列表据此过滤，文件夹里也能看到它
        void claimDoc(id, folderId).catch(() => {})
      }
      onViewChange('doc')
    },
    [onViewChange],
  )

  const openFromManager = useCallback(
    (id: string) => {
      selectDoc(id)
      onViewChange('doc')
    },
    [selectDoc, onViewChange],
  )

  // 文档在文件夹里、且已登录时，补一份文件夹表用来翻译路径上的名字
  useEffect(() => {
    if (!user || !docMeta.folderId) {
      setFolders([])
      return
    }
    let alive = true
    listFolders()
      .then((list) => {
        if (alive) setFolders(list)
      })
      .catch(() => {
        if (alive) setFolders([])
      })
    return () => {
      alive = false
    }
  }, [docMeta.folderId, user])

  const folderTrail = docMeta.folderId ? folderPath(docMeta.folderId, folders) : []

  // 面包屑里的文件夹/「我的空间」：切回管理页并停在对应位置，走 SPA 不刷新
  const openManagerFolder = useCallback(
    (id: string | null) => {
      setManagerFolderId(id)
      goManage()
      onViewChange('manager')
    },
    [onViewChange],
  )

  // 文档页通过左上角面包屑回到管理页根目录；走 SPA 切换，不整页刷新
  const backToManager = useCallback(() => {
    openManagerFolder(null)
  }, [openManagerFolder])

  // 浏览器前进/后退按钮也要跟着切，且不产生整页刷新
  useEffect(() => {
    const onPop = () => {
      // 管理页没有当前文档，别用默认的 welcome 覆盖正在看的会话
      if (isManageRoute()) return
      const id = readDocId()
      if (id === session.docId) return
      setSession(switchDoc(id))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [session.docId])

  const [outlineOpen, setOutlineOpen] = useState(
    () => localStorage.getItem(OUTLINE_KEY) !== '0',
  )

  // AI 入口只对已登录用户开放；面板优先于大纲，关闭后大纲按原偏好回来
  const [agentOpen, setAgentOpen] = useState(false)
  const aiEnabled = Boolean(user)

  useEffect(() => {
    localStorage.setItem(OUTLINE_KEY, outlineOpen ? '1' : '0')
  }, [outlineOpen])

  // 换文档就是换上下文，面板会话不该跨文档延续
  useEffect(() => {
    setAgentOpen(false)
  }, [session.docId])

  /**
   * RichDocEditor 上报编辑器实例。entry 带上当时的 docId/docType，
   * 外层据此判断实例是否还属于当前文档（见 editor 的派生逻辑）。
   * 函数式更新 + 全等短路：deps 变化重跑上报时若值没变就保持原引用，
   * 避免每渲染一次都换一个新对象触发无意义的重渲染。
   */
  const onEditorReady = useCallback(
    (ready: Editor | null) => {
      if (!ready) return
      setEditorEntry((prev) =>
        prev &&
        prev.editor === ready &&
        prev.docId === session.docId &&
        prev.docType === docType
          ? prev
          : { editor: ready, docId: session.docId, docType },
      )
    },
    [session.docId, docType],
  )

  // 切文档后从顶部开始读：旧文档的滚动深度对新文档没有意义，
  // 残留下来还会让大纲的高亮一开场就停在一个错误的位置。
  useEffect(() => {
    canvasRef.current?.scrollTo({ top: 0 })
  }, [session.docId])

  const [restoring, setRestoring] = useState(false)
  const restoreCurrent = useCallback(async () => {
    if (restoring) return
    setRestoring(true)
    try {
      await restoreDoc(session.docId)
    } catch {
      // 失败时保持横幅，用户可以再点一次
    } finally {
      setRestoring(false)
    }
  }, [restoring, session.docId])

  // 开发期把编辑器挂到 window 上，方便在控制台或自动化里直接操作文档
  useEffect(() => {
    if (import.meta.env.DEV) {
      const w = window as unknown as Record<string, unknown>
      w.__docEditor = editor
      w.__docSession = session
    }
  }, [editor, session])

  /**
   * 会话首次同步完成前不渲染任何编辑器。
   *
   * 类型是随 meta 从协同通道读到的，sync 之前永远是默认的 'doc'。
   * 若此刻就挂编辑器，打开 markdown/脑图/表格时会先闪一下富文本编辑器
   * 和大纲再跳成真实类型——这就是切换文档时整块编辑区「闪变」的来源。
   */
  const [synced, setSynced] = useState(session.provider.synced)
  useEffect(() => {
    const provider = session.provider
    setSynced(provider.synced)
    if (provider.synced) return
    const onSync = (flag: boolean) => {
      if (flag) setSynced(true)
    }
    provider.on('sync', onSync)
    return () => provider.off('sync', onSync)
  }, [session])

  // 管理页与文档页共用应用外壳和顶部栏，内容区各自独立
  if (view === 'manager') {
    return (
      <div className="app-page">
        <DocManager
          user={user ?? { id: '', username: '', displayName: '访客', createdAt: 0 }}
          folderId={managerFolderId}
          onFolderChange={setManagerFolderId}
          onOpenDoc={openFromManager}
          onCreateDoc={createDoc}
          onLogout={onLogout}
          onUserUpdate={onUserUpdate}
        />
      </div>
    )
  }

  return (
    <div className="app-page">
      <main className="main">
        <>
        <AppHeader
          user={user}
          onLogin={onLogin}
          onLogout={onLogout}
          onUserUpdate={onUserUpdate}
          breadcrumb={
            <>
              <button
                type="button"
                title="返回文档管理"
                data-role="manage-link"
                onClick={backToManager}
              >
                我的空间
              </button>
              {folderTrail.map((folder) => (
                <span key={folder.id} className="app-crumb-part">
                  <span className="crumb-sep">/</span>
                  <button
                    type="button"
                    data-role="crumb-folder"
                    onClick={() => openManagerFolder(folder.id)}
                  >
                    {folder.name}
                  </button>
                </span>
              ))}
              <span className="crumb-sep">/</span>
              <span className="crumb-current">{docMeta.title || '未命名文档'}</span>
              <span className="crumb-type" style={{ color: typeInfo.color }}>
                {typeInfo.label}
              </span>
            </>
          }
          actions={
            <>
              <NewDocMenu onCreate={createDoc} />
              <StatusBadge provider={session.provider} />
              <Collaborators provider={session.provider} />
              {docType === 'doc' && <FormatMenu editor={editor} />}
              <span className="share-btn">分享</span>
            </>
          }
        />

        <div className={agentOpen ? 'workspace-body is-agent' : 'workspace-body'}>
        <div
          ref={canvasRef}
          className="canvas"
        >
          <article className="page" data-doc-type={docType}>
            {!synced ? (
              <div className="doc-loading">正在加载文档…</div>
            ) : (
              <>
                {/* 别人把这篇删了，你手里还开着：给出提示和就地恢复入口，不强行踢人 */}
                {docMeta.deletedAt !== null && (
                  <div className="trash-banner">
                    <span>
                      此文档已在回收站中
                      {docMeta.deletedBy ? `（由 ${docMeta.deletedBy} 删除）` : ''}
                      ，恢复后才会出现在「我的空间」。
                    </span>
                    <button
                      className="trash-banner-btn"
                      onClick={restoreCurrent}
                      disabled={restoring}
                    >
                      {restoring ? '恢复中…' : '恢复'}
                    </button>
                  </div>
                )}
                <TitleInput doc={session.doc} />
                <MetaLine meta={docMeta} />

                {docType === 'doc' && (
                  <RichDocEditor
                    key={session.docId}
                    session={session}
                    onReady={onEditorReady}
                  />
                )}
                {docType === 'markdown' && <MarkdownEditor doc={session.doc} />}
                {docType === 'mindmap' && <MindmapEditor doc={session.doc} />}
                {docType === 'stage' && <StageEditor doc={session.doc} />}
                {docType === 'sheet' && <SheetEditor doc={session.doc} />}

                <footer className="page-foot">
                  内容由 Yjs CRDT 实时合并，刷新页面不会丢失
                  {docType === 'doc' ? ' · 选中文字可唤出格式工具' : ''}
                </footer>
              </>
            )}
          </article>
        </div>

        {aiEnabled && agentOpen && (
          <AgentDock
            docTitle={docMeta.title}
            onClose={() => setAgentOpen(false)}
            getContext={aiContext}
          />
        )}
        </div>

        {aiEnabled && !agentOpen && <AgentFab onOpen={() => setAgentOpen(true)} />}

        {/* 气泡挂 body，不参与文档子树的生命周期 */}
        {docType === 'doc' && <BubbleFormatBar editor={editor} />}

        {docType === 'doc' && <SlashMenu editor={editor} enabled={aiEnabled} />}

        {docType === 'doc' && !agentOpen && (
          <Outline
            editor={editor}
            canvasRef={canvasRef}
            open={outlineOpen}
            onToggle={() => setOutlineOpen((v) => !v)}
          />
        )}
        </>
      </main>
    </div>
  )
}
