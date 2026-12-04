import { useEffect, useState } from 'react'
import { getCachedUser, logout as logoutAccount, type User } from './auth'
import { hasDocParam, refreshAccountIdentity } from './collab'
import { goManage, isManageRoute, MANAGE_PATH } from './router'
import { LoginPage } from './components/LoginPage'
import { Workspace, type View } from './Workspace'

/**
 * 顶层只负责决定「显示登录页还是工作区」，并按 URL 选择视图：
 * - /manage          文档管理页，需要登录；
 * - /?doc=<id>       文档编辑页，可直接打开（分享 / 既有测试脚本）。
 */
export default function App() {
  const [user, setUser] = useState<User | null>(() => getCachedUser())
  const [view, setView] = useState<View>(() =>
    isManageRoute() || !hasDocParam() ? 'manager' : 'doc',
  )

  useEffect(() => {
    // 根地址统一收敛到 /manage，避免同一个页面有两种 URL
    if (!isManageRoute() && !hasDocParam()) {
      window.history.replaceState(null, '', MANAGE_PATH)
    }
    const onPop = () => setView(isManageRoute() ? 'manager' : 'doc')
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const needLogin = !user && view === 'manager'

  if (needLogin) {
    return (
      <LoginPage
        onSuccess={(next) => {
          setUser(next)
          if (!isManageRoute()) goManage()
          setView('manager')
        }}
      />
    )
  }

  return (
    <Workspace
      user={user}
      view={view}
      onViewChange={setView}
      onLogin={() => {
        if (!isManageRoute()) goManage()
        setView('manager')
      }}
      onLogout={() => {
        void logoutAccount()
        setUser(null)
        if (!isManageRoute()) goManage()
        setView('manager')
      }}
      onUserUpdate={(next) => {
        setUser(next)
        refreshAccountIdentity(next.displayName)
      }}
    />
  )
}
