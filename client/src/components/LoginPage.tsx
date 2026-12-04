import { useState } from 'react'
import { login, register, type User } from '../auth'

interface Props {
  onSuccess: (user: User) => void
}

type Mode = 'login' | 'register'

export function LoginPage({ onSuccess }: Props) {
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const switchMode = (next: Mode) => {
    setMode(next)
    setError(null)
  }

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const user =
        mode === 'login'
          ? await login(username, password)
          : await register(username, password, displayName)
      onSuccess(user)
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-page">
      <section className="auth-hero">
        <div className="auth-hero-inner">
          <div className="auth-brand">
            <span className="auth-brand-mark">AD</span>
            <span>Agent Doc</span>
          </div>
          <h1>让想法在同一篇文档里生长</h1>
          <p className="auth-hero-desc">
            多人实时协作、四种文档形态、清晰的文件夹管理。登录后即可开始整理你的空间。
          </p>
          <ul className="auth-points">
            <li><span>01</span>多人同步编辑，光标与修改实时可见</li>
            <li><span>02</span>文档 / Markdown / 脑图 / 表格随手切换</li>
            <li><span>03</span>卡片与列表视图，文件夹井井有条</li>
          </ul>
          <div className="auth-hero-foot">Yjs CRDT · 本地快照持久化</div>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <h2 className="auth-title">{mode === 'login' ? '欢迎回来' : '创建账号'}</h2>
          <p className="auth-subtitle">
            {mode === 'login' ? '输入账号继续你的文档工作' : '几秒钟即可拥有自己的文档空间'}
          </p>

          <form
            className="auth-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <label className="auth-field">
              <span>用户名</span>
              <input
                className="auth-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="2-24 位字母、数字或下划线"
                autoComplete="username"
                autoFocus
              />
            </label>

            {mode === 'register' && (
              <label className="auth-field">
                <span>昵称</span>
                <input
                  className="auth-input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="协作者看到的名字"
                  autoComplete="nickname"
                />
              </label>
            )}

            <label className="auth-field">
              <span>密码</span>
              <input
                className="auth-input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? '至少 6 位' : '请输入密码'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
            </label>

            {error && <div className="auth-error">{error}</div>}

            <button className="btn btn-primary auth-submit" type="submit" disabled={busy}>
              {busy ? '请稍候…' : mode === 'login' ? '登录' : '注册并登录'}
            </button>
          </form>

          <div className="auth-demo">
            <span>测试账号</span>
            <code>demo</code>
            <span className="auth-demo-sep">/</span>
            <code>demo123</code>
          </div>

          <div className="auth-switch">
            {mode === 'login' ? '还没有账号？' : '已经有账号了？'}
            <button type="button" onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}>
              {mode === 'login' ? '立即注册' : '去登录'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
