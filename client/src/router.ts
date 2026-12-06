/**
 * 轻量路由：只有两条路径
 * - /manage        文档管理页（需要登录）
 * - /?doc=<id>     文档编辑页（可免登录直接打开）
 *
 * 用 History API 实现，不引入路由库；Vite 的 SPA fallback 会把 /manage 指回 index.html。
 * 路由前缀取自 Vite 的 base：部署到 GitHub Pages 项目站点（/<repo>/）时也要带上，
 * 否则 pushState 会把地址写到站点根目录之外。
 */
const BASE = import.meta.env.BASE_URL.replace(/\/+$/, '')

export const MANAGE_PATH = `${BASE}/manage`

export function isManageRoute(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === MANAGE_PATH
}

export function docPath(id: string): string {
  return `${BASE}/?doc=${encodeURIComponent(id)}`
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
