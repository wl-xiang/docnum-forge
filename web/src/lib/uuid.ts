// Chrome 84 supports crypto.getRandomValues in both secure and non-secure (intranet IP) contexts,
// whereas crypto.randomUUID requires Chrome 92 + secure context. Never use crypto.randomUUID().

export function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out)
    return out
  }
  // Extremely defensive fallback (never hit in Chrome 84).
  for (let i = 0; i < len; i++) {
    out[i] = Math.floor(Math.random() * 256)
  }
  return out
}

export function uuidV4(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex: string[] = []
  for (let i = 0; i < b.length; i++) {
    hex.push((b[i] < 16 ? '0' : '') + b[i].toString(16))
  }
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  )
}

export function generatePassword(length = 12): string {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789@#$'
  const bytes = randomBytes(length)
  let s = ''
  for (let i = 0; i < length; i++) {
    s += chars[bytes[i] % chars.length]
  }
  return s
}
