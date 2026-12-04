import type { DocMeta } from '../meta'
import { formatExact, formatShort } from '../meta'
import { nameInitial } from '../avatar'

interface Props {
  meta: DocMeta
}

/**
 * 标题下方的文档信息条：创建人 + 一个时间。
 *   未修改过 → 创建于
 *   修改过   → 修改于（替换创建时间，不并列展示）
 * 两个时间都显示既冗余又挤，创建时间想看时可以 hover 精确时间或查版本历史。
 */
export function MetaLine({ meta }: Props) {
  // 首次 sync 完成前没有 createdAt，先不渲染，避免闪一下占位再跳字
  if (meta.createdAt === null) return null

  const modified = meta.updatedAt !== null
  // 与顶栏头像同一套规则：统一取名字的第一个字
  const badge = nameInitial(meta.createdBy)

  return (
    <div className="doc-meta">
      <span
        className="doc-meta-avatar"
        style={{ background: meta.createdColor }}
        title={meta.createdBy || '匿名'}
        aria-hidden
      >
        {badge}
      </span>
      <span className="doc-meta-owner">{meta.createdBy || '匿名'}</span>
      <span className="doc-meta-sep">·</span>
      {modified ? (
        <span
          className="doc-meta-updated"
          title={`${meta.updatedBy || '匿名'} 修改于 ${formatExact(meta.updatedAt!)}（创建于 ${formatExact(meta.createdAt)}）`}
        >
          修改于 {formatShort(meta.updatedAt!)}
        </span>
      ) : (
        <span title={formatExact(meta.createdAt)}>创建于 {formatShort(meta.createdAt)}</span>
      )}
    </div>
  )
}
