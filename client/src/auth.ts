import { apiBase } from './doclist'

export interface User {
  id: string
  username: string
  displayName: string
  createdAt: number
}

const TOKEN_KEY = 'agent-doc:token'
const USER_KEY = 'agent-doc:user'

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? ''
}

export function getCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? (JSON.parse(raw) as User) : null
  } catch {
    return null
  }
}

function saveSession(token: string, user: User) {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

/** 所有需要登录的接口统一走这里，自动带上 token 并把错误转成可读文案 */
export async function authRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken()
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  })
  const data: unknown = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = (data as { error?: string }).error
    if (message === 'unauthorized') throw new Error('登录已失效，请重新登录')
    throw new Error(message || `请求失败（${res.status}）`)
  }
  return data as T
}

interface AuthResult {
  token: string
  user: User
}

export async function login(username: string, password: string): Promise<User> {
  const result = await authRequest<AuthResult>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  saveSession(result.token, result.user)
  return result.user
}

export async function register(
  username: string,
  password: string,
  displayName: string,
): Promise<User> {
  const result = await authRequest<AuthResult>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password, displayName }),
  })
  saveSession(result.token, result.user)
  return result.user
}

export async function updateProfile(displayName: string): Promise<User> {
  const result = await authRequest<{ user: User }>('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify({ displayName }),
  })
  localStorage.setItem(USER_KEY, JSON.stringify(result.user))
  return result.user
}

export async function logout(): Promise<void> {
  try {
    await authRequest('/api/auth/logout', { method: 'POST' })
  } finally {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
  }
}
