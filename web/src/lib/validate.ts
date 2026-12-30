export function byteLength(s: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(s).length
  }
  return unescape(encodeURIComponent(s)).length
}

export function runeLen(s: string): number {
  return Array.from(s).length
}

export function validUsername(u: string): boolean {
  return /^[a-z0-9_.-]{4,32}$/.test(u.trim().toLowerCase())
}

export function validatePassword(pw: string): string | null {
  const n = byteLength(pw)
  if (n < 8) return '密码长度至少为 8 个字符'
  if (n > 72) return '密码长度不能超过 72 字节'
  return null
}

export function validateUsername(u: string): string | null {
  const v = u.trim()
  if (!v) return '请输入登录名'
  if (!validUsername(v)) return '登录名须为 4–32 位字母、数字、下划线、点或中划线'
  return null
}

export function validateDisplayName(name: string): string | null {
  const n = runeLen(name.trim())
  if (n < 1 || n > 50) return '显示名称须为 1–50 个字符'
  return null
}

export function validateApplicationTitle(title: string): string | null {
  const n = runeLen(title.trim())
  if (n < 1) return '请输入发文标题'
  if (n > 200) return '发文标题不能超过 200 个字符'
  return null
}

export function validateRemark(remark: string): string | null {
  if (runeLen(remark.trim()) > 500) return '备注不能超过 500 个字符'
  return null
}

export function validateTemplateName(name: string): string | null {
  const n = runeLen(name.trim())
  if (n < 1) return '请输入模板名称'
  if (n > 50) return '模板名称不能超过 50 个字符'
  return null
}
