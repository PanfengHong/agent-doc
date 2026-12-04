import { useEffect, useState } from 'react'
import type * as Y from 'yjs'
import type { CollabSession } from './collab'
import { parseDocType, type DocType } from './doctypes'

export type MetaValue = string | number

/**
 * 写文档元信息时打上的 origin 标记。
 * 自己和远端产生的 update 都要能区分开：
 * - 远端（origin === provider）：时间由对方客户端记，本端不重复写，否则两端互相触发；
 * - 自己写 meta（origin === META_ORIGIN）：本质不是「内容被修改」，不应再刷新修改时间。
 */
const META_ORIGIN = Symbol('doc-meta')

/** 新建文档 seeding 时复用同一个 origin：它不是用户编辑，不该刷修改时间 */
export function getMetaOrigin() {
  return META_ORIGIN
}

export function getMeta(doc: Y.Doc) {
  return doc.getMap<MetaValue>('meta')
}

/**
 * 尚未落笔的「修改时间」写入。
 * 它是防抖 1.2s 的，用户打完字立刻切文档时旧 Y.Doc 会被销毁，
 * 这一次编辑就永远不会反映在元信息里——切文档前先调 flushMetaWrite()。
 */
let pendingWrite: (() => void) | null = null

export function flushMetaWrite() {
  pendingWrite?.()
  pendingWrite = null
}

export interface DocMeta {
  title: string
  /** 文档类型，决定渲染哪种编辑器；老文档没有该字段时按富文本处理 */
  docType: DocType
  /** 所在文件夹；null 表示在「我的空间」根目录 */
  folderId: string | null
  createdBy: string
  createdColor: string
  createdAt: number | null
  updatedAt: number | null
  updatedBy: string
  /** 非 null 表示这篇文档在回收站里（由服务端软删除接口写入，随快照同步） */
  deletedAt: number | null
  deletedBy: string
}

function read(meta: Y.Map<MetaValue>): DocMeta {
  const folderId = meta.get('folderId')
  return {
    title: (meta.get('title') as string) ?? '',
    docType: parseDocType(meta.get('docType')),
    folderId: typeof folderId === 'string' && folderId ? folderId : null,
    createdBy: (meta.get('createdBy') as string) ?? '',
    createdColor: (meta.get('createdColor') as string) ?? '#3370ff',
    createdAt: (meta.get('createdAt') as number) ?? null,
    updatedAt: (meta.get('updatedAt') as number) ?? null,
    updatedBy: (meta.get('updatedBy') as string) ?? '',
    deletedAt: (meta.get('deletedAt') as number) ?? null,
    deletedBy: (meta.get('deletedBy') as string) ?? '',
  }
}

export function useDocMeta(session: CollabSession): DocMeta {
  const { doc, provider, identity } = session
  const meta = getMeta(doc)
  const [state, setState] = useState<DocMeta>(() => read(meta))

  // 1) 元信息本身也要跟随协同实时刷新（B 的修改时间要能推到 A 的界面上）
  useEffect(() => {
    const sync = () => setState(read(meta))
    meta.observe(sync)
    sync()
    return () => meta.unobserve(sync)
  }, [meta])

  // 2) 认领创建信息。
  // 必须等首次 sync 完成再判断，否则本地文档还是空的，会把「打开别人的文档」
  // 误判成「新建文档」，创建人和创建时间就被覆盖了。
  // 并发认领时 Y.Map 按 clientID 定序取其一，各端最终看到的是同一个值。
  useEffect(() => {
    const claim = () => {
      if (meta.has('createdAt')) return
      doc.transact(() => {
        meta.set('createdBy', identity.name)
        meta.set('createdColor', identity.color)
        meta.set('createdAt', Date.now())
      }, META_ORIGIN)
    }

    if (provider.synced) {
      claim()
      return
    }
    provider.once('sync', claim)
    return () => provider.off('sync', claim)
  }, [doc, meta, provider, identity])

  // 3) 内容（含标题）变动后刷新修改时间。
  // 走 Y.Doc 的 update 事件而不是 Tiptap 的 transaction：
  // update 会带上 origin，能干净地区分本地编辑与远端同步。
  useEffect(() => {
    let timer: number | undefined

    const write = () => {
      pendingWrite = null
      doc.transact(() => {
        meta.set('updatedAt', Date.now())
        meta.set('updatedBy', identity.name)
      }, META_ORIGIN)
    }

    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === provider) return
      if (origin === META_ORIGIN) return

      window.clearTimeout(timer)
      timer = window.setTimeout(write, 1200)
      pendingWrite = write
    }

    doc.on('update', onUpdate)
    return () => {
      doc.off('update', onUpdate)
      window.clearTimeout(timer)
      if (pendingWrite === write) pendingWrite = null
    }
  }, [doc, meta, provider, identity])

  return state
}

function pad(n: number) {
  return String(n).padStart(2, '0')
}

/** 精确时间，用于 hover 提示 */
export function formatExact(ts: number) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`
}

/** 列表里展示的短时间：今天 / 昨天 / 月日 / 年月日 */
export function formatShort(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()

  if (sameDay(d, now)) return `今天 ${hhmm}`

  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(d, yesterday)) return `昨天 ${hhmm}`

  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`
}
