/**
 * 轻量路由：只有两条路径
 * - /manage        文档管理页（需要登录）
 * - /?doc=<id>     文档编辑页（可免登录直接打开）
 *
 * 用 History API 实现，不引入路由库；Vite 的 SPA fallback 会把 /manage 指回 index.html。
 */
export const MANAGE_PATH = '/manage'

export function isManageRoute(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === MANAGE_PATH
}

export function docPath(id: string): string {
  return `/?doc=${encodeURIComponent(id)}`
}

export function goManage() {
  window.history.pushState(null, '', MANAGE_PATH)
}

export function goDoc(id: string) {
  window.history.pushState(null, '', docPath(id))
}

export function replaceDoc(id: string) {
  window.history.replaceState(null, '', docPath(id))
}
