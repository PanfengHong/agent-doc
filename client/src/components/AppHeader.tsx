import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { User } from '../auth'
import { nameInitial } from '../avatar'
import { ProfileSettingsDialog } from './ProfileSettingsDialog'

interface Props {
  user: User | null
  breadcrumb: ReactNode
  /** 页面自己的操作区，例如文档页的分享 / 管理页的搜索与新建 */
  actions?: ReactNode
  onLogin?: () => void
  onLogout: () => void
  onUserUpdate: (user: User) => void
}

function SettingsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.8 4h10.4M2.8 8h10.4M2.8 12h10.4M5.2 2.4v3.2M10.4 6.4v3.2M4.7 10.4v3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

function LogoutIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6.4 3H3.2v10h3.2M6.8 8h7M11 5.2 13.8 8 11 10.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * 文档页与文档管理页共用同一个应用外壳的顶部栏。
 * 品牌、面包屑、账号区放在这里统一维护，页面只通过 actions 注入自己的工具。
 */
export function AppHeader({
  user,
  breadcrumb,
  actions,
  onLogin,
  onLogout,
  onUserUpdate,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const accountRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!accountRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <div className="app-brand">
            <span className="app-brand-mark">AD</span>
            <span>Agent Doc</span>
          </div>

          <div className="app-header-crumb">{breadcrumb}</div>

          <div className="app-header-actions">
            {actions}
            {user ? (
              <div className="app-account-wrap" ref={accountRef}>
                <button
                  className="app-account app-account-trigger"
                  type="button"
                  title="账号菜单"
                  aria-label="账号菜单"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  data-role="account-trigger"
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <span className="app-avatar">{nameInitial(user.displayName)}</span>
                  <span className="app-account-name">{user.displayName}</span>
                </button>

                {menuOpen && (
                  <div className="account-menu" role="menu" data-role="account-menu">
                    <div className="account-menu-head">
                      <span className="app-avatar account-menu-avatar">
                        {nameInitial(user.displayName)}
                      </span>
                      <span className="account-menu-meta">
                        <strong className="account-menu-name">{user.displayName}</strong>
                        <span className="account-menu-username">@{user.username}</span>
                      </span>
                    </div>

                    <div className="account-menu-divider" role="separator" />

                    <button
                      className="account-menu-item"
                      type="button"
                      role="menuitem"
                      data-role="account-settings"
                      onClick={() => {
                        setMenuOpen(false)
                        setSettingsOpen(true)
                      }}
                    >
                      <SettingsIcon />
                      个人设置
                    </button>

                    <div className="account-menu-divider" role="separator" />

                    <button
                      className="account-menu-item is-danger"
                      type="button"
                      role="menuitem"
                      data-role="account-logout"
                      onClick={() => {
                        setMenuOpen(false)
                        onLogout()
                      }}
                    >
                      <LogoutIcon />
                      退出登录
                    </button>
                  </div>
                )}
              </div>
            ) : onLogin ? (
              <button className="btn" type="button" onClick={onLogin}>
                登录
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {settingsOpen && user && (
        <ProfileSettingsDialog
          user={user}
          onClose={() => setSettingsOpen(false)}
          onSaved={onUserUpdate}
        />
      )}
    </>
  )
}
