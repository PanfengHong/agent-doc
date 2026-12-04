import { useEffect, useState, type ReactNode } from 'react'

interface Props {
  open: boolean
  title: string
  description?: ReactNode
  confirmText: string
  /** 危险操作（红色按钮） */
  danger?: boolean
  /** 操作失败时展示在弹窗内的错误 */
  error?: string | null
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 轻量确认弹窗。
 * 刻意不用 window.confirm：原生弹窗会阻塞 JS 线程、样式不可控，
 * 而且在 CDP 里需要通过 Page.handleJavaScriptDialog 单独处理才能自动化。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmText,
  danger,
  error,
  busy,
  onConfirm,
  onCancel,
}: Props) {
  // 打开过一次之后才挂载，避免首屏多出一个隐藏的遮罩层
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    if (open) setMounted(true)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
      if (e.key === 'Enter') onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onCancel, onConfirm])

  if (!mounted || !open) return null

  return (
    <div className="dialog-mask" onMouseDown={busy ? undefined : onCancel}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        // 点弹窗内部不该关闭
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">{title}</h2>
        {description && <p className="dialog-desc">{description}</p>}
        {error && <p className="dialog-error">{error}</p>}
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel} disabled={busy} data-role="cancel">
            取消
          </button>
          <button
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
            data-role="confirm"
          >
            {busy ? '处理中…' : confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}
