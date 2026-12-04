import { useEffect, useRef, useState } from 'react'
import { DOC_TYPES, type DocType } from '../doctypes'
import { DocTypeIcon } from './DocTypeIcon'

interface Props {
  onCreate: (type: DocType) => void
}

/**
 * 侧栏「我的空间」右侧的加号：展开五种文档类型。
 * 不做成「先建空文档、再在文档里选类型」——类型决定用哪套编辑器，
 * 建完再改等于要迁移数据，必须在建之前定。
 */
export function NewDocMenu({ onCreate }: Props) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="new-doc" ref={wrapRef}>
      <button
        type="button"
        className={`nav-add${open ? ' is-open' : ''}`}
        title="新建文档"
        aria-label="新建文档"
        aria-haspopup="menu"
        aria-expanded={open}
        data-role="new-doc-trigger"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 3.2v9.6M3.2 8h9.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {open && (
        <div className="new-doc-menu" role="menu" data-role="new-doc-menu">
          <div className="new-doc-caption">新建</div>
          {DOC_TYPES.map((info) => (
            <button
              key={info.type}
              type="button"
              className="new-doc-item"
              role="menuitem"
              data-doc-type={info.type}
              onClick={() => {
                setOpen(false)
                onCreate(info.type)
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
        </div>
      )}
    </div>
  )
}
