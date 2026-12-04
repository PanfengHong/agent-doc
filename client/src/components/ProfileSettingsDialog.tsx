import { useEffect, useState } from 'react'
import { updateProfile, type User } from '../auth'

interface Props {
  user: User
  onClose: () => void
  onSaved: (user: User) => void
}

function joinedDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

/** 个人设置：目前账号可修改的只有昵称，用户名与加入时间只读展示 */
export function ProfileSettingsDialog({ user, onClose, onSaved }: Props) {
  const [displayName, setDisplayName] = useState(user.displayName)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const submit = async () => {
    if (busy) return
    const name = displayName.trim()
    if (!name) {
      setError('请填写昵称')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await updateProfile(name)
      onSaved(next)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dialog-mask" onMouseDown={busy ? undefined : onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="个人设置"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="dialog-title">个人设置</h2>
        <p className="dialog-desc">修改昵称后，文档管理页和协作光标会使用新名字。</p>

        <div className="profile-meta">
          <div className="profile-meta-row">
            <span>账号</span>
            <strong>@{user.username}</strong>
          </div>
          <div className="profile-meta-row">
            <span>加入时间</span>
            <span>{joinedDate(user.createdAt)}</span>
          </div>
        </div>

        <label className="mgr-field">
          <span>昵称</span>
          <input
            className="mgr-input"
            value={displayName}
            autoFocus
            maxLength={24}
            data-role="profile-display-name"
            onChange={(e) => setDisplayName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
          />
        </label>

        {error && <p className="dialog-error">{error}</p>}

        <div className="dialog-actions">
          <button className="btn" type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="button"
            data-role="profile-save"
            onClick={() => void submit()}
            disabled={busy || !displayName.trim()}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
