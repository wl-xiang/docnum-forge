import { describe, expect, it } from 'vitest'
import { generatePassword, randomBytes, uuidV4 } from '../uuid'

describe('uuid 与密码随机生成（不依赖 crypto.randomUUID）', () => {
  it('uuidV4 符合 RFC 4122 v4 格式', () => {
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    for (let i = 0; i < 50; i++) {
      expect(uuidV4()).toMatch(re)
    }
  })

  it('多次生成不重复', () => {
    const set = new Set<string>()
    for (let i = 0; i < 1000; i++) set.add(uuidV4())
    expect(set.size).toBe(1000)
  })

  it('randomBytes 返回指定长度 Uint8Array', () => {
    expect(randomBytes(16).length).toBe(16)
    expect(randomBytes(16)).toBeInstanceOf(Uint8Array)
  })

  it('generatePassword 生成长度符合预期的非空字符串', () => {
    const p = generatePassword(12)
    expect(typeof p).toBe('string')
    expect(p.length).toBe(12)
    expect(generatePassword(12)).not.toBe(p)
  })
})
