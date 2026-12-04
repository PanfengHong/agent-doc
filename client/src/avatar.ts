/**
 * 头像占位文字：还没有上传头像时，统一取名字的第一个字。
 * 用 Array.from 而不是 slice(0, 1)，避免把 emoji 之类的代理对切成半个字。
 */
export function nameInitial(name: string): string {
  const trimmed = name.trim()
  return trimmed ? Array.from(trimmed)[0] : '?'
}
