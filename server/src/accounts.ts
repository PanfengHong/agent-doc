/**
 * 账号与会话的轻量持久化。
 *
 * 项目本身没有数据库，账号 / 会话和文档快照一样放在 server/data 下：
 * 密码用 scrypt 加盐哈希，不存明文；会话是随机 token，重启后依然有效。
 * 这是本地演示级别的实现，生产环境应换成正式的认证服务与 HTTPS Cookie。
 */
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface User {
  id: string
  username: string
  displayName: string
  createdAt: number
}

interface StoredUser extends User {
  salt: string
  hash: string
}

interface Session {
  userId: string
  createdAt: number
}

const DATA_DIR = resolve(process.cwd(), 'data')
const USERS_FILE = join(DATA_DIR, 'users.json')
const SESSIONS_FILE = join(DATA_DIR, 'sessions.json')

export function readStore<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    const text = readFileSync(file, 'utf8')
    return text.trim() ? (JSON.parse(text) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeStore(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value, null, 2))
}

function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString('hex')
}

function verifyPassword(password: string, stored: StoredUser) {
  const actual = Buffer.from(hashPassword(password, stored.salt), 'hex')
  const expected = Buffer.from(stored.hash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function publicUser(user: StoredUser | User): User {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    createdAt: user.createdAt,
  }
}

function issueToken(userId: string) {
  const sessions = readStore<Record<string, Session>>(SESSIONS_FILE, {})
  const token = randomBytes(24).toString('hex')
  sessions[token] = { userId, createdAt: Date.now() }
  writeStore(SESSIONS_FILE, sessions)
  return token
}

export function register(
  usernameRaw: string,
  password: string,
  displayNameRaw: string,
): { token: string; user: User } {
  const username = usernameRaw.trim().toLowerCase()
  const displayName = displayNameRaw.trim()
  if (!/^[a-z0-9_]{2,24}$/.test(username)) {
    throw new Error('用户名需为 2-24 位字母、数字或下划线')
  }
  if (password.length < 6) throw new Error('密码至少 6 位')
  if (!displayName) throw new Error('请填写昵称')
  if (displayName.length > 24) throw new Error('昵称最多 24 个字')

  const users = readStore<StoredUser[]>(USERS_FILE, [])
  if (users.some((u) => u.username === username)) throw new Error('用户名已被占用')

  const salt = randomBytes(16).toString('hex')
  const user: StoredUser = {
    id: randomUUID(),
    username,
    displayName,
    createdAt: Date.now(),
    salt,
    hash: hashPassword(password, salt),
  }
  users.push(user)
  writeStore(USERS_FILE, users)
  return { token: issueToken(user.id), user: publicUser(user) }
}

export function login(
  usernameRaw: string,
  password: string,
): { token: string; user: User } {
  const username = usernameRaw.trim().toLowerCase()
  const users = readStore<StoredUser[]>(USERS_FILE, [])
  const user = users.find((u) => u.username === username)
  if (!user || !verifyPassword(password, user)) throw new Error('用户名或密码错误')
  return { token: issueToken(user.id), user: publicUser(user) }
}

export function updateProfile(userId: string, displayNameRaw: string): User {
  const displayName = displayNameRaw.trim()
  if (!displayName) throw new Error('请填写昵称')
  if (displayName.length > 24) throw new Error('昵称最多 24 个字')

  const users = readStore<StoredUser[]>(USERS_FILE, [])
  const user = users.find((u) => u.id === userId)
  if (!user) throw new Error('账号不存在')
  user.displayName = displayName
  writeStore(USERS_FILE, users)
  return publicUser(user)
}

export function userByToken(token: string): User | null {
  if (!token) return null
  const sessions = readStore<Record<string, Session>>(SESSIONS_FILE, {})
  const session = sessions[token]
  if (!session) return null
  const users = readStore<StoredUser[]>(USERS_FILE, [])
  const user = users.find((u) => u.id === session.userId)
  return user ? publicUser(user) : null
}

export function logout(token: string) {
  const sessions = readStore<Record<string, Session>>(SESSIONS_FILE, {})
  if (token in sessions) {
    delete sessions[token]
    writeStore(SESSIONS_FILE, sessions)
  }
}
