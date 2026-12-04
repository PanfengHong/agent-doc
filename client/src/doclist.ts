import { useEffect, useState } from 'react'
import { parseDocType, type DocType } from './doctypes'

export type DocScope = 'active' | 'trash'

export interface DocListItem {
  id: string
  title: string
  /** 文档类型，服务端从每篇文档的 meta 读出 */
  docType: DocType
  /** 归属用户；老文档没有该字段，服务端返回 null */
  ownerId: string | null
  /** 所在文件夹；null 表示根目录 */
  folderId: string | null
  createdAt: number | null
  updatedAt: number | null
  /** 非 null 表示在回收站里 */
  deletedAt: number | null
  deletedBy: string
  clients: number
}

export const DEFAULT_DOC_TITLE = '未命名文档'

/**
 * 变更广播：删除/恢复/彻底删除完成后立刻通知所有列表刷新，
 * 不用干等下一轮 8s 轮询。用 window 事件而不是共享 store，
 * 是因为列表数据本来就归服务端所有，这里只需要一个「该重新拉了」的信号。
 */
const DOCS_CHANGED = 'agent-doc:docs-changed'

function notifyChanged() {
  window.dispatchEvent(new Event(DOCS_CHANGED))
}

/** 新建文档之类不走接口的变更，手动通知列表刷新 */
export function notifyDocsChanged() {
  notifyChanged()
}

export function apiBase(): string {
  const configured = import.meta.env.VITE_API_URL
  if (configured) return configured
  return `${window.location.protocol}//${window.location.hostname}:1234`
}

function api(path: string) {
  return `${apiBase()}${path}`
}

async function readError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string }
    if (data.error === 'online') return '文档正在被别人编辑，暂时不能彻底删除'
    if (data.error) return data.error
  } catch {
    // 响应不是 JSON，退化成状态码提示
  }
  return `请求失败（${res.status}）`
}

/**
 * 侧栏列表：真实数据源是协同服务端 /api/docs，不再是写死的前端常量。
 * 8s 轮询：别人改了标题/有改动，这边最多滞后几秒就能看到。
 * enabled=false 时不发请求——回收站列表只在展开后才开始拉。
 */
export function useDocList(scope: DocScope, enabled = true): DocListItem[] {
  const [list, setList] = useState<DocListItem[]>([])

  useEffect(() => {
    if (!enabled) return
    let disposed = false

    const load = async () => {
      try {
        const res = await fetch(api(scope === 'trash' ? '/api/docs?trash=1' : '/api/docs'))
        if (!res.ok) return
        const data = (await res.json()) as Array<
          Omit<DocListItem, 'docType'> & { docType: string }
        >
        // 服务端返回的是裸字符串，统一收敛成受控的联合类型
        if (!disposed) setList(data.map((d) => ({ ...d, docType: parseDocType(d.docType) })))
      } catch {
        // 服务端暂时不可达：保持现有列表，不闪空
      }
    }

    load()
    const timer = window.setInterval(load, 8000)
    window.addEventListener(DOCS_CHANGED, load)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener(DOCS_CHANGED, load)
    }
  }, [scope, enabled])

  return list
}

/** 移入回收站（软删除）：文档内容与快照都还在，可以恢复 */
export async function trashDoc(id: string, by: string) {
  const res = await fetch(
    api(`/api/docs/${encodeURIComponent(id)}?by=${encodeURIComponent(by)}`),
    { method: 'DELETE' },
  )
  if (!res.ok) throw new Error(await readError(res))
  notifyChanged()
}

/** 从回收站恢复 */
export async function restoreDoc(id: string) {
  const res = await fetch(api(`/api/docs/${encodeURIComponent(id)}/restore`), {
    method: 'POST',
  })
  if (!res.ok) throw new Error(await readError(res))
  notifyChanged()
}

/** 彻底删除：服务端会删快照并销毁房间，有人在线时会被拒绝 */
export async function purgeDoc(id: string) {
  const res = await fetch(api(`/api/docs/${encodeURIComponent(id)}?purge=1`), {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(await readError(res))
  notifyChanged()
}
