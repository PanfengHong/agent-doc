import { authRequest } from './auth'
import type { DocListItem } from './doclist'

export interface Folder {
  id: string
  name: string
  parentId: string | null
  ownerId: string
  createdAt: number
  docCount?: number
}

export function listFolders() {
  return authRequest<Folder[]>('/api/folders')
}

/** 从一个文件夹往上回溯，返回从根到它的完整路径（找不到的层级直接截断） */
export function folderPath(id: string | null, folders: Folder[]): Folder[] {
  const path: Folder[] = []
  let cursor = id
  let guard = 0
  while (cursor && guard < 20) {
    const folder = folders.find((f) => f.id === cursor)
    if (!folder) break
    path.unshift(folder)
    cursor = folder.parentId
    guard += 1
  }
  return path
}

export function createFolder(name: string, parentId: string | null) {
  return authRequest<{ folder: Folder }>('/api/folders', {
    method: 'POST',
    body: JSON.stringify({ name, parentId }),
  })
}

export function renameFolder(id: string, name: string) {
  return authRequest<{ folder: Folder }>(`/api/folders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export function deleteFolder(id: string) {
  return authRequest<{ ok: boolean }>(`/api/folders/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

/** 新建文档后把归属与所在文件夹写进 Y.Doc meta */
export function claimDoc(id: string, folderId: string | null) {
  return authRequest<{ ok: boolean }>(
    `/api/docs/${encodeURIComponent(id)}/claim`,
    {
      method: 'POST',
      body: JSON.stringify({ folderId }),
    },
  )
}

export function moveDoc(id: string, folderId: string | null) {
  return authRequest<{ ok: boolean }>(
    `/api/docs/${encodeURIComponent(id)}/move`,
    {
      method: 'POST',
      body: JSON.stringify({ folderId }),
    },
  )
}

export function renameDoc(id: string, title: string) {
  return authRequest<{ ok: boolean }>(
    `/api/docs/${encodeURIComponent(id)}/rename`,
    {
      method: 'POST',
      body: JSON.stringify({ title }),
    },
  )
}

export function listManagedDocs(folderId: string | null) {
  return authRequest<DocListItem[]>(`/api/docs?folder=${folderId ?? 'root'}`)
}

/** 回收站：全局列表（不按文件夹），服务端按登录用户过滤并只返回已软删除的文档 */
export function listTrashedDocs() {
  return authRequest<DocListItem[]>('/api/docs?trash=1')
}

/** 保存当前文件夹里文档的拖拽顺序（整份序列覆盖） */
export function reorderDocs(folderId: string | null, ids: string[]) {
  return authRequest<{ ok: boolean; ids: string[] }>('/api/docs/reorder', {
    method: 'POST',
    body: JSON.stringify({ folderId, ids }),
  })
}
