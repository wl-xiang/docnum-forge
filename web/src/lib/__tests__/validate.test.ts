import { describe, expect, it } from 'vitest'
import {
  byteLength,
  validUsername,
  validateApplicationTitle,
  validateDisplayName,
  validatePassword,
  validateRemark,
  validateTemplateName,
  validateUsername,
} from '../validate'

describe('表单字段校验（与后端字节/字符规则对齐）', () => {
  it('byteLength 按 UTF-8 字节数计算（中文 3 字节、Emoji 4 字节）', () => {
    expect(byteLength('abc')).toBe(3)
    expect(byteLength('密码')).toBe(6)
    expect(byteLength('😀')).toBe(4)
  })

  it('登录名规则：4–32 位字母/数字/_ . -（自动忽略大小写与首尾空白，与后端 NormalizeUsername 一致）', () => {
    expect(validateUsername('abc')).not.toBeNull() // 少于 4 位
    expect(validateUsername('zhangsan01')).toBeNull()
    expect(validateUsername('a_b.c-1')).toBeNull()
    expect(validateUsername('User01')).toBeNull() // 后端 NormalizeUsername 转小写
    expect(validUsername(' User01 ')).toBe(true)
    expect(validateUsername('张三')).not.toBeNull()
    expect(validateUsername('')).not.toBeNull()
  })

  it('密码规则按 8–72 字节校验（UTF-8 字节数）', () => {
    expect(validatePassword('abcd1234')).toBeNull()
    expect(validatePassword('abc123')).not.toBeNull() // 6 字节
    expect(validatePassword('密')).not.toBeNull() // 3 字节
    expect(validatePassword('密码密码')).toBeNull() // 4 字 × 3 字节 = 12 字节 >= 8
    expect(validatePassword('a'.repeat(72))).toBeNull()
    expect(validatePassword('a'.repeat(73))).not.toBeNull()
  })

  it('显示姓名、标题、备注、模板名称长度约束（去除首尾空白后按字符数）', () => {
    expect(validateDisplayName('')).not.toBeNull()
    expect(validateDisplayName('张三')).toBeNull()
    expect(validateDisplayName('王'.repeat(50))).toBeNull()
    expect(validateDisplayName('王'.repeat(51))).not.toBeNull()

    expect(validateApplicationTitle('')).not.toBeNull()
    expect(validateApplicationTitle('   ')).not.toBeNull()
    expect(validateApplicationTitle('关于申请文号的请示')).toBeNull()
    expect(validateApplicationTitle('题'.repeat(200))).toBeNull()
    expect(validateApplicationTitle('题'.repeat(201))).not.toBeNull()

    expect(validateRemark('')).toBeNull()
    expect(validateRemark('备'.repeat(500))).toBeNull()
    expect(validateRemark('备'.repeat(501))).not.toBeNull()

    expect(validateTemplateName('')).not.toBeNull()
    expect(validateTemplateName('发文模板')).toBeNull()
    expect(validateTemplateName('模'.repeat(51))).not.toBeNull()
  })
})
