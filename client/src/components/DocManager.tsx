import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import type { User } from '../auth'
import {
  DEFAULT_DOC_TITLE,
  purgeDoc,
  restoreDoc,
  trashDoc,
  type DocListItem,
} from '../doclist'
import { DOC_TYPES, docTypeInfo, type DocType } from '../doctypes'
import { formatShort } from '../meta'
import {
  createFolder,
  deleteFolder,
  folderPath,
  listFolders,
  listManagedDocs,
  listTrashedDocs,
  moveDoc,
  renameDoc,
  renameFolder,
  reorderDocs,
  type Folder,
} from '../manage'
import { AppHeader } from './AppHeader'
import { ConfirmDialog } from './ConfirmDialog'
import { DocTypeIcon } from './DocTypeIcon'

interface Props {
  user: User
  /** 当前所在文件夹；由外层保管，文档页的面包屑也能把人送回来 */
  folderId: string | null
  onFolderChange: (id: string | null) => void
  onOpenDoc: (id: string) => void
  onCreateDoc: (type: DocType, folderId: string | null) => void
  onLogout: () => void
  onUserUpdate: (user: User) => void
}

type ViewMode = 'grid' | 'list'

type NameAction =
  | { kind: 'create-folder' }
  | { kind: 'rename-folder'; target: Folder }
  | { kind: 'rename-doc'; target: DocListItem }

type PendingDelete =
  | { kind: 'folder'; id: string; name: string }
  | { kind: 'doc'; id: string; name: string }

const VIEW_KEY = 'agent-doc:manager-view'

function docTitle(raw: string) {
  return raw.trim() || DEFAULT_DOC_TITLE
}

/**
 * 把 fromId 挪到 toId 前面/后面。返回原数组表示顺序没变，
 * 便于调用方据此跳过保存请求。
 */
function reorderList(
  list: DocListItem[],
  fromId: string,
  toId: string,
  after: boolean,
): DocListItem[] {
  if (fromId === toId) return list
  const from = list.findIndex((d) => d.id === fromId)
  if (from < 0 || !list.some((d) => d.id === toId)) return list
  const next = [...list]
  const [moved] = next.splice(from, 1)
  const target = next.findIndex((d) => d.id === toId)
  next.splice(after ? target + 1 : target, 0, moved)
  return next.every((d, i) => d.id === list[i].id) ? list : next
}

function FolderIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.8 4.6c0-.7.6-1.3 1.3-1.3h3l1.4 1.6h5.4c.7 0 1.3.6 1.3 1.3v5.5c0 .7-.6 1.3-1.3 1.3H3.1c-.7 0-1.3-.6-1.3-1.3z"
        fill="currentColor"
        opacity="0.18"
      />
      <path
        d="M1.8 4.6c0-.7.6-1.3 1.3-1.3h3l1.4 1.6h5.4c.7 0 1.3.6 1.3 1.3v5.5c0 .7-.6 1.3-1.3 1.3H3.1c-.7 0-1.3-.6-1.3-1.3z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PencilIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="m3 11.2-.3 2.1 2.1-.3 7-7-1.8-1.8zM10.4 3.4l1.1-1.1a.7.7 0 0 1 1 0l1.2 1.2a.7.7 0 0 1 0 1l-1.1 1.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function MoveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.4 12.4V5.8c0-.7.6-1.3 1.3-1.3h8.6M9.8 3l2.6 1.5-2.6 1.5M2.4 12.4h8.6c.7 0 1.3-.6 1.3-1.3V7.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.8 4.3h10.4M6.2 4.3V2.9h3.6v1.4M4.2 4.3l.6 8.3a.9.9 0 0 0 .9.8h4.6a.9.9 0 0 0 .9-.8l.6-8.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function RestoreIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.4 6.2A5.2 5.2 0 1 1 2.9 9.6M3.4 6.2V2.9M3.4 6.2h3.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function GridIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1" fill="currentColor" />
      <rect x="9" y="2" width="5" height="5" rx="1" fill="currentColor" />
      <rect x="2" y="9" width="5" height="5" rx="1" fill="currentColor" />
      <rect x="9" y="9" width="5" height="5" rx="1" fill="currentColor" />
    </svg>
  )
}

function ListIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.5 4h8M5.5 8h8M5.5 12h8M2.6 4h.1M2.6 8h.1M2.6 12h.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

interface NameDialogProps {
  title: string
  label: string
  value: string
  error: string | null
  busy: boolean
  onChange: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
}

function NameDialog({
  title,
  label,
  value,
  error,
  busy,
  onChange,
  onCancel,
  onConfirm,
}: NameDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
      if (e.key === 'Enter') onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel, onConfirm])

  return (
    <div className="dialog-mask" onMouseDown={busy ? undefined : onCancel}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="dialog-title">{title}</h2>
        <label className="mgr-field">
          <span>{label}</span>
          <input
            className="mgr-input"
            value={value}
            autoFocus
            maxLength={100}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
        {error && <p className="dialog-error">{error}</p>}
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={onConfirm} disabled={busy}>
            {busy ? '处理中…' : '确定'}
          </button>
        </div>
      </div>
    </div>
  )
}

interface MoveDialogProps {
  folders: Folder[]
  value: string
  error: string | null
  busy: boolean
  onChange: (value: string) => void
  onCancel: () => void
  onConfirm: () => void
}

function MoveDialog({ folders, value, error, busy, onChange, onCancel, onConfirm }: MoveDialogProps) {
  return (
    <div className="dialog-mask" onMouseDown={busy ? undefined : onCancel}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="移动文档" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="dialog-title">移动到文件夹</h2>
        <p className="dialog-desc">选择「根目录」会把文档放回最外层。</p>
        <label className="mgr-field">
          <span>目标位置</span>
          <select className="mgr-input mgr-select" value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="root">根目录</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </label>
        {error && <p className="dialog-error">{error}</p>}
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={onConfirm} disabled={busy}>
            {busy ? '处理中…' : '移动'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function DocManager({
  user,
  folderId,
  onFolderChange,
  onOpenDoc,
  onCreateDoc,
  onLogout,
  onUserUpdate,
}: Props) {
  const [folders, setFolders] = useState<Folder[]>([])
  const [docs, setDocs] = useState<DocListItem[]>([])
  const [view, setView] = useState<ViewMode>(() =>
    localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid',
  )
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [nameAction, setNameAction] = useState<NameAction | null>(null)
  const [nameValue, setNameValue] = useState('')
  const [moving, setMoving] = useState<DocListItem | null>(null)
  const [moveTarget, setMoveTarget] = useState('root')
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  // 回收站：和「我的空间」共用一套卡片 / 列表，只是数据源与操作不同
  const [scope, setScope] = useState<'active' | 'trash'>('active')
  const [pendingPurge, setPendingPurge] = useState<DocListItem | null>(null)
  // 删除 / 恢复 / 彻底删除之后的一次性提示，带「查看回收站」入口
  const [notice, setNotice] = useState<string | null>(null)
  // 拖拽排序：dragId 是被拖的文档，dropHint 表示落点在那篇的左侧/上方或右侧/下方
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<{ id: string; after: boolean } | null>(null)
  const createRef = useRef<HTMLDivElement>(null)

  const load = async () => {
    try {
      const [folderList, docList] = await Promise.all([
        listFolders(),
        scope === 'trash' ? listTrashedDocs() : listManagedDocs(folderId),
      ])
      setFolders(folderList)
      setDocs(docList)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setLoading(true)
    void load()
    // folderId / scope 变化时才需要重新拉取；load 内部只依赖这两个值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderId, scope])

  useEffect(() => {
    if (!createOpen) return
    const onDown = (e: MouseEvent) => {
      if (!createRef.current?.contains(e.target as Node)) setCreateOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreateOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [createOpen])

  const switchView = (next: ViewMode) => {
    setView(next)
    localStorage.setItem(VIEW_KEY, next)
  }

  const path = folderPath(folderId, folders)
  const childFolders = folders.filter((f) => f.parentId === folderId)
  const keyword = query.trim().toLowerCase()
  const visibleDocs = docs.filter(
    (d) =>
      !keyword ||
      docTitle(d.title).toLowerCase().includes(keyword) ||
      d.id.toLowerCase().includes(keyword),
  )

  // 搜索过滤时顺序的含义不明确，干脆关掉拖拽；回收站也不支持排序
  const canDrag = !keyword && scope === 'active'

  const enterTrash = () => {
    setScope('trash')
    setQuery('')
    setNotice(null)
    setError(null)
  }

  const leaveTrash = () => {
    setScope('active')
    setQuery('')
    setNotice(null)
    setError(null)
  }

  const beginDrag = (e: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (!canDrag) {
      e.preventDefault()
      return
    }
    setDragId(id)
    setDropHint(null)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }

  const overDoc = (e: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (!dragId || dragId === id) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    // 卡片是横向排列，看左右半区；列表行看上下半区
    const after =
      view === 'grid'
        ? e.clientX > rect.left + rect.width / 2
        : e.clientY > rect.top + rect.height / 2
    if (dropHint?.id !== id || dropHint.after !== after) setDropHint({ id, after })
  }

  const leaveDoc = (e: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDropHint((hint) => (hint?.id === id ? null : hint))
  }

  const endDrag = () => {
    setDragId(null)
    setDropHint(null)
  }

  const dropOnDoc = (e: ReactDragEvent<HTMLDivElement>, id: string) => {
    e.preventDefault()
    const fromId = dragId
    const after = dropHint?.id === id ? dropHint.after : false
    endDrag()
    if (!fromId || fromId === id) return
    const next = reorderList(docs, fromId, id, after)
    if (next === docs) return
    setDocs(next)
    void reorderDocs(folderId, next.map((d) => d.id)).catch((err) => {
      setError(err instanceof Error ? err.message : '顺序保存失败')
      void load()
    })
  }

  // 拖拽相关的类名与事件，卡片/行两套结构共用
  const dragProps = (id: string) => ({
    draggable: canDrag,
    onDragStart: (e: ReactDragEvent<HTMLDivElement>) => beginDrag(e, id),
    onDragEnd: endDrag,
    onDragOver: (e: ReactDragEvent<HTMLDivElement>) => overDoc(e, id),
    onDragLeave: (e: ReactDragEvent<HTMLDivElement>) => leaveDoc(e, id),
    onDrop: (e: ReactDragEvent<HTMLDivElement>) => dropOnDoc(e, id),
  })

  const dragClass = (id: string) =>
    [
      dragId === id ? 'is-dragging' : '',
      dropHint?.id === id ? (dropHint.after ? 'is-drop-after' : 'is-drop-before') : '',
    ]
      .filter(Boolean)
      .join(' ')

  const openName = (action: NameAction) => {    setError(null)
    setNameAction(action)
    setNameValue(
      action.kind === 'create-folder'
        ? ''
        : action.kind === 'rename-folder'
          ? action.target.name
          : docTitle(action.target.title),
    )
  }

  const submitName = async () => {
    if (!nameAction || busy) return
    const value = nameValue.trim()
    if (!value) {
      setError(nameAction.kind === 'rename-doc' ? '标题不能为空' : '名称不能为空')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (nameAction.kind === 'create-folder') {
        await createFolder(value, folderId)
      } else if (nameAction.kind === 'rename-folder') {
        await renameFolder(nameAction.target.id, value)
      } else {
        await renameDoc(nameAction.target.id, value)
      }
      setNameAction(null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const submitMove = async () => {
    if (!moving || busy) return
    setBusy(true)
    setError(null)
    try {
      await moveDoc(moving.id, moveTarget === 'root' ? null : moveTarget)
      setMoving(null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '移动失败')
    } finally {
      setBusy(false)
    }
  }

  const submitDelete = async () => {
    if (!pendingDelete || busy) return
    setBusy(true)
    setError(null)
    try {
      if (pendingDelete.kind === 'folder') {
        await deleteFolder(pendingDelete.id)
      } else {
        await trashDoc(pendingDelete.id, user.displayName)
      }
      const wasDoc = pendingDelete.kind === 'doc'
      setPendingDelete(null)
      // 文档是软删除：明确告诉用户去哪找回来
      if (wasDoc) setNotice(`「${pendingDelete.name}」已移入回收站`)
      await load()
    } catch (e) {
      const message = e instanceof Error ? e.message : '操作失败'
      setError(message === 'not-empty' ? '文件夹不为空，请先移走里面的内容' : message)
    } finally {
      setBusy(false)
    }
  }

  const submitRestore = async (doc: DocListItem) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await restoreDoc(doc.id)
      setNotice(`「${docTitle(doc.title)}」已恢复到我的空间`)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复失败')
    } finally {
      setBusy(false)
    }
  }

  const submitPurge = async () => {
    if (!pendingPurge || busy) return
    setBusy(true)
    setError(null)
    try {
      await purgeDoc(pendingPurge.id)
      setNotice(`「${docTitle(pendingPurge.title)}」已彻底删除`)
      setPendingPurge(null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : '彻底删除失败')
    } finally {
      setBusy(false)
    }
  }

  const folderActions = (folder: Folder) => (
    <div className="mgr-card-actions">
      <button
        className="mgr-mini-btn"
        title="重命名"
        aria-label={`重命名 ${folder.name}`}
        onClick={(e) => {
          e.stopPropagation()
          openName({ kind: 'rename-folder', target: folder })
        }}
      >
        <PencilIcon />
      </button>
      <button
        className="mgr-mini-btn is-danger"
        title="删除文件夹"
        aria-label={`删除 ${folder.name}`}
        onClick={(e) => {
          e.stopPropagation()
          setError(null)
          setPendingDelete({ kind: 'folder', id: folder.id, name: folder.name })
        }}
      >
        <TrashIcon />
      </button>
    </div>
  )

  const docActions = (doc: DocListItem) => (
    <div className="mgr-card-actions">
      <button
        className="mgr-mini-btn"
        data-role="doc-rename"
        title="重命名"
        aria-label={`重命名 ${docTitle(doc.title)}`}
        onClick={(e) => {
          e.stopPropagation()
          openName({ kind: 'rename-doc', target: doc })
        }}
      >
        <PencilIcon />
      </button>
      <button
        className="mgr-mini-btn"
        data-role="doc-move"
        title="移动到文件夹"
        aria-label={`移动 ${docTitle(doc.title)}`}
        onClick={(e) => {
          e.stopPropagation()
          setError(null)
          setMoving(doc)
          setMoveTarget(doc.folderId ?? 'root')
        }}
      >
        <MoveIcon />
      </button>
      <button
        className="mgr-mini-btn is-danger"
        data-role="doc-delete"
        title="移入回收站"
        aria-label={`删除 ${docTitle(doc.title)}`}
        onClick={(e) => {
          e.stopPropagation()
          setError(null)
          setPendingDelete({ kind: 'doc', id: doc.id, name: docTitle(doc.title) })
        }}
      >
        <TrashIcon />
      </button>
    </div>
  )

  return (
    <div className="mgr">
      <AppHeader
        user={user}
        onLogout={onLogout}
        onUserUpdate={onUserUpdate}
        breadcrumb={
          scope === 'trash' ? (
            <>
              <button type="button" onClick={leaveTrash}>我的空间</button>
              <span className="app-crumb-part">
                <span className="crumb-sep">/</span>
                <span className="crumb-current">回收站</span>
              </span>
            </>
          ) : (
            <>
              <button type="button" onClick={() => onFolderChange(null)}>我的空间</button>
              {path.map((folder) => (
                <span key={folder.id} className="app-crumb-part">
                  <span className="crumb-sep">/</span>
                  <button type="button" onClick={() => onFolderChange(folder.id)}>{folder.name}</button>
                </span>
              ))}
            </>
          )
        }
        actions={
          <div className="mgr-actions">
            <div className="mgr-search">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
                <path d="m10.2 10.2 3 3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索文档"
                aria-label="搜索文档"
              />
            </div>
            {scope === 'active' && (
              <div className="mgr-create" ref={createRef}>
                <button
                  className="btn btn-primary"
                  type="button"
                  aria-label="新建"
                  aria-haspopup="menu"
                  aria-expanded={createOpen}
                  data-role="mgr-create-trigger"
                  onClick={() => setCreateOpen((v) => !v)}
                >
                  ＋ 新建
                </button>
                {createOpen && (
                  <div className="new-doc-menu mgr-create-menu" role="menu">
                    <div className="new-doc-caption">新建到当前位置</div>
                    {DOC_TYPES.map((info) => (
                      <button
                        key={info.type}
                        type="button"
                        className="new-doc-item"
                        role="menuitem"
                        data-doc-type={info.type}
                        onClick={() => {
                          setCreateOpen(false)
                          onCreateDoc(info.type, folderId)
                        }}
                      >
                        <span className="new-doc-icon" style={{ color: info.color }}>
                          <DocTypeIcon type={info.type} size={16} />
                        </span>
                        <span className="new-doc-text">
                          <span className="new-doc-label">{info.label}</span>
                          <span className="new-doc-desc">{info.desc}</span>
                        </span>
                      </button>
                    ))}
                    <div className="new-doc-divider" role="separator" />
                    <button
                      type="button"
                      className="new-doc-item"
                      role="menuitem"
                      data-role="mgr-create-folder"
                      onClick={() => {
                        setCreateOpen(false)
                        openName({ kind: 'create-folder' })
                      }}
                    >
                      <span className="new-doc-icon is-folder">
                        <FolderIcon size={16} />
                      </span>
                      <span className="new-doc-text">
                        <span className="new-doc-label">文件夹</span>
                        <span className="new-doc-desc">把文档整理到新文件夹</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
            <div className="mgr-view-toggle" role="group" aria-label="视图切换">
              <button
                type="button"
                className={view === 'grid' ? 'is-active' : ''}
                title="卡片视图"
                aria-label="卡片视图"
                onClick={() => switchView('grid')}
              >
                <GridIcon />
              </button>
              <button
                type="button"
                className={view === 'list' ? 'is-active' : ''}
                title="列表视图"
                aria-label="列表视图"
                onClick={() => switchView('list')}
              >
                <ListIcon />
              </button>
            </div>
          </div>
        }
      />

      <div className="mgr-body">
        <div className="mgr-heading">
          <div>
            <h1>{scope === 'trash' ? '回收站' : path.length ? path[path.length - 1].name : '我的空间'}</h1>
            <p>
              {scope === 'trash'
                ? `${docs.length} 篇文档 · 恢复后回到原来的文件夹`
                : `${childFolders.length} 个文件夹 · ${docs.length} 篇文档`}
              {view === 'grid' ? ' · 卡片视图' : ' · 列表视图'}
            </p>
          </div>
          {scope === 'trash' ? (
            <button
              type="button"
              className="mgr-trash-entry"
              data-role="trash-back"
              onClick={leaveTrash}
            >
              ← 返回我的空间
            </button>
          ) : (
            <button
              type="button"
              className="mgr-trash-entry"
              data-role="trash-entry"
              onClick={enterTrash}
            >
              <TrashIcon />
              回收站
            </button>
          )}
        </div>

        {notice && (
          <div className="mgr-banner is-info">
            <span>{notice}</span>
            <span className="mgr-banner-actions">
              {scope === 'active' && (
                <button type="button" className="is-link" onClick={enterTrash}>
                  查看回收站
                </button>
              )}
              <button type="button" onClick={() => setNotice(null)}>关闭</button>
            </span>
          </div>
        )}

        {error && !nameAction && !moving && !pendingDelete && !pendingPurge && (
          <div className="mgr-banner">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>关闭</button>
          </div>
        )}

        {loading ? (
          <div className="mgr-empty">正在加载…</div>
        ) : scope === 'trash' ? (
          <>
            <section className="mgr-section">
              <h2 className="mgr-section-title">已删除的文档 <span>{visibleDocs.length}</span></h2>
              {visibleDocs.length === 0 ? (
                <div className="mgr-empty">
                  {keyword ? '没有匹配的文档' : '回收站是空的，删除的文档会先放到这里，直到你彻底删除。'}
                </div>
              ) : view === 'grid' ? (
                <div className="mgr-grid" data-view="grid">
                  {visibleDocs.map((doc) => {
                    const info = docTypeInfo(doc.docType)
                    return (
                      <div
                        key={doc.id}
                        className="mgr-card is-trash"
                        data-doc-id={doc.id}
                        data-doc-type={doc.docType}
                        data-doc-title={docTitle(doc.title)}
                      >
                        <button className="mgr-card-open" type="button" onClick={() => onOpenDoc(doc.id)}>
                          <span className="mgr-card-icon" style={{ color: info.color, background: `${info.color}18` }}>
                            <DocTypeIcon type={doc.docType} size={20} />
                          </span>
                          <span className="mgr-card-main">
                            <strong title={docTitle(doc.title)}>{docTitle(doc.title)}</strong>
                            <small>
                              {info.label} · 删除于 {doc.deletedAt ? formatShort(doc.deletedAt) : '—'}
                            </small>
                          </span>
                        </button>
                        <div className="mgr-card-actions is-static">
                          <button
                            className="mgr-mini-btn"
                            type="button"
                            title="恢复"
                            aria-label={`恢复 ${docTitle(doc.title)}`}
                            data-role="trash-restore"
                            disabled={busy}
                            onClick={() => void submitRestore(doc)}
                          >
                            <RestoreIcon />
                          </button>
                          <button
                            className="mgr-mini-btn is-danger"
                            type="button"
                            title="彻底删除"
                            aria-label={`彻底删除 ${docTitle(doc.title)}`}
                            data-role="trash-purge"
                            disabled={busy}
                            onClick={() => {
                              setError(null)
                              setPendingPurge(doc)
                            }}
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="mgr-list" data-view="list">
                  <div className="mgr-list-head">
                    <span>名称</span><span>类型</span><span>删除时间</span><span>操作</span>
                  </div>
                  {visibleDocs.map((doc) => {
                    const info = docTypeInfo(doc.docType)
                    return (
                      <div
                        key={doc.id}
                        className="mgr-row"
                        data-doc-id={doc.id}
                        data-doc-type={doc.docType}
                        data-doc-title={docTitle(doc.title)}
                      >
                        <button className="mgr-row-name" type="button" onClick={() => onOpenDoc(doc.id)}>
                          <span className="mgr-row-icon" style={{ color: info.color }}>
                            <DocTypeIcon type={doc.docType} />
                          </span>
                          <span title={docTitle(doc.title)}>{docTitle(doc.title)}</span>
                        </button>
                        <span className="mgr-row-type">{info.label}</span>
                        <span className="mgr-row-time">
                          {doc.deletedAt ? formatShort(doc.deletedAt) : '—'}
                        </span>
                        <span className="mgr-row-actions">
                          <div className="mgr-card-actions is-static">
                            <button
                              className="mgr-mini-btn"
                              type="button"
                              title="恢复"
                              aria-label={`恢复 ${docTitle(doc.title)}`}
                              data-role="trash-restore"
                              disabled={busy}
                              onClick={() => void submitRestore(doc)}
                            >
                              <RestoreIcon />
                            </button>
                            <button
                              className="mgr-mini-btn is-danger"
                              type="button"
                              title="彻底删除"
                              aria-label={`彻底删除 ${docTitle(doc.title)}`}
                              data-role="trash-purge"
                              disabled={busy}
                              onClick={() => {
                                setError(null)
                                setPendingPurge(doc)
                              }}
                            >
                              <TrashIcon />
                            </button>
                          </div>
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            {childFolders.length > 0 && (
              <section className="mgr-section">
                <h2 className="mgr-section-title">文件夹 <span>{childFolders.length}</span></h2>
                {view === 'grid' ? (
                  <div className="mgr-grid">
                    {childFolders.map((folder) => (
                      <div key={folder.id} className="mgr-card is-folder" onDoubleClick={() => onFolderChange(folder.id)}>
                        <button className="mgr-card-open" type="button" onClick={() => onFolderChange(folder.id)}>
                          <span className="mgr-card-icon is-folder"><FolderIcon size={20} /></span>
                          <span className="mgr-card-main">
                            <strong title={folder.name}>{folder.name}</strong>
                            <small>{folder.docCount ?? 0} 个文档</small>
                          </span>
                        </button>
                        {folderActions(folder)}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mgr-list">
                    {childFolders.map((folder) => (
                      <div key={folder.id} className="mgr-row">
                        <button className="mgr-row-name" type="button" onClick={() => onFolderChange(folder.id)}>
                          <span className="mgr-row-icon is-folder"><FolderIcon /></span>
                          <span>{folder.name}</span>
                        </button>
                        <span className="mgr-row-type">文件夹</span>
                        <span className="mgr-row-time">{formatShort(folder.createdAt)}</span>
                        <span className="mgr-row-actions">{folderActions(folder)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            <section className="mgr-section">
              <h2 className="mgr-section-title">文档 <span>{visibleDocs.length}</span></h2>
              {visibleDocs.length === 0 ? (
                <div className="mgr-empty">
                  {keyword ? '没有匹配的文档' : '这个位置还没有文档，点右上角「新建文档」开始吧'}
                </div>
              ) : view === 'grid' ? (
                <div className="mgr-grid" data-view="grid">
                  {visibleDocs.map((doc) => {
                    const info = docTypeInfo(doc.docType)
                    return (
                      <div
                        key={doc.id}
                        className={`mgr-card ${dragClass(doc.id)}`.trim()}
                        data-doc-id={doc.id}
                        data-doc-type={doc.docType}
                        data-doc-title={docTitle(doc.title)}
                        onDoubleClick={() => onOpenDoc(doc.id)}
                        {...dragProps(doc.id)}
                      >
                        <button className="mgr-card-open" type="button" onClick={() => onOpenDoc(doc.id)}>
                          <span className="mgr-card-icon" style={{ color: info.color, background: `${info.color}18` }}>
                            <DocTypeIcon type={doc.docType} size={20} />
                          </span>
                          <span className="mgr-card-main">
                            <strong title={docTitle(doc.title)}>{docTitle(doc.title)}</strong>
                            <small>{info.label} · {doc.updatedAt ?? doc.createdAt ? formatShort((doc.updatedAt ?? doc.createdAt)!) : '刚刚'}</small>
                          </span>
                        </button>
                        {docActions(doc)}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="mgr-list" data-view="list">
                  <div className="mgr-list-head">
                    <span>名称</span><span>类型</span><span>修改时间</span><span>操作</span>
                  </div>
                  {visibleDocs.map((doc) => {
                    const info = docTypeInfo(doc.docType)
                    return (
                      <div
                        key={doc.id}
                        className={`mgr-row ${dragClass(doc.id)}`.trim()}
                        data-doc-id={doc.id}
                        data-doc-type={doc.docType}
                        data-doc-title={docTitle(doc.title)}
                        {...dragProps(doc.id)}
                      >
                        <button className="mgr-row-name" type="button" onClick={() => onOpenDoc(doc.id)}>
                          <span className="mgr-row-icon" style={{ color: info.color }}>
                            <DocTypeIcon type={doc.docType} />
                          </span>
                          <span title={docTitle(doc.title)}>{docTitle(doc.title)}</span>
                        </button>
                        <span className="mgr-row-type">{info.label}</span>
                        <span className="mgr-row-time">
                          {doc.updatedAt ?? doc.createdAt ? formatShort((doc.updatedAt ?? doc.createdAt)!) : '—'}
                        </span>
                        <span className="mgr-row-actions">{docActions(doc)}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {childFolders.length === 0 && docs.length === 0 && (
              <div className="mgr-empty mgr-empty-page">
                <FolderIcon size={28} />
                <p>当前位置是空的</p>
                <span>新建文件夹或文档，把内容整理到这里</span>
              </div>
            )}
          </>
        )}
      </div>

      {nameAction && (
        <NameDialog
          title={
            nameAction.kind === 'create-folder'
              ? '新建文件夹'
              : nameAction.kind === 'rename-folder'
                ? '重命名文件夹'
                : '重命名文档'
          }
          label={nameAction.kind === 'rename-doc' ? '文档标题' : '文件夹名称'}
          value={nameValue}
          error={error}
          busy={busy}
          onChange={setNameValue}
          onCancel={() => {
            if (!busy) { setNameAction(null); setError(null) }
          }}
          onConfirm={() => void submitName()}
        />
      )}

      {moving && (
        <MoveDialog
          folders={folders}
          value={moveTarget}
          error={error}
          busy={busy}
          onChange={setMoveTarget}
          onCancel={() => {
            if (!busy) { setMoving(null); setError(null) }
          }}
          onConfirm={() => void submitMove()}
        />
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={pendingDelete?.kind === 'folder' ? '删除文件夹？' : '移入回收站？'}
        description={
          pendingDelete === null ? null : pendingDelete.kind === 'folder' ? (
            <>「{pendingDelete.name}」将被删除；里面还有内容时无法删除。</>
          ) : (
            <>「{pendingDelete.name}」将移入回收站，之后可以恢复。</>
          )
        }
        confirmText={pendingDelete?.kind === 'folder' ? '删除文件夹' : '移入回收站'}
        danger={pendingDelete?.kind === 'folder'}
        error={error}
        busy={busy}
        onConfirm={() => void submitDelete()}
        onCancel={() => {
          if (!busy) { setPendingDelete(null); setError(null) }
        }}
      />

      <ConfirmDialog
        open={pendingPurge !== null}
        title="彻底删除？"
        description={
          pendingPurge === null ? null : (
            <>「{docTitle(pendingPurge.title)}」将被永久删除，快照一并销毁，无法恢复。</>
          )
        }
        confirmText="彻底删除"
        danger
        error={error}
        busy={busy}
        onConfirm={() => void submitPurge()}
        onCancel={() => {
          if (!busy) { setPendingPurge(null); setError(null) }
        }}
      />
    </div>
  )
}
