import { describe, expect, it } from 'vitest'
import type { Block } from '../types'
import { padNumber, renderBlocks, renderPreviewString, validateBlocks } from '../blocks'

const XG_2024: Block[] = [
  { type: 'text', value: '湘公〔' },
  { type: 'year', value: '2024' },
  { type: 'text', value: '〕' },
  { type: 'number' },
  { type: 'text', value: '号' },
]

describe('blocks 格式块构建与校验', () => {
  it('渲染湘公〔2024〕34号与补零序号', () => {
    expect(renderBlocks(XG_2024, 34, 0)).toBe('湘公〔2024〕34号')
    expect(renderBlocks(XG_2024, 34, 3)).toBe('湘公〔2024〕034号')
    expect(renderBlocks(XG_2024, 1234, 3)).toBe('湘公〔2024〕1234号') // 超出补零宽度不截断
    expect(padNumber(5, 5)).toBe('00005')
    expect(padNumber(5, 0)).toBe('5')
  })

  it('renderPreviewString 用占位符替换序号位', () => {
    expect(renderPreviewString(XG_2024, 'N')).toBe('湘公〔2024〕N号')
  })

  it('合法的湘公模板通过校验', () => {
    expect(validateBlocks(XG_2024)).toEqual([])
  })

  it('年份块必须为 4 位数字', () => {
    const bad = [{ type: 'text', value: 'A' }, { type: 'year', value: '24' }, { type: 'number' }] as Block[]
    const errs = validateBlocks(bad)
    expect(errs.length).toBeGreaterThan(0)
    expect(errs.join('')).toContain('4 位数字')
    const badAlpha = [{ type: 'text', value: 'A' }, { type: 'year', value: '20ab' }, { type: 'number' }] as Block[]
    expect(validateBlocks(badAlpha).join('')).toContain('4 位数字')
  })

  it('必须有且仅有一个序号块', () => {
    const zeroNum = [{ type: 'text', value: '文号' }, { type: 'year', value: '2024' }] as Block[]
    expect(validateBlocks(zeroNum).join('')).toContain('有且只有一个')
    const twoNum = [{ type: 'text', value: '文号' }, { type: 'number' }, { type: 'number' }] as Block[]
    expect(validateBlocks(twoNum).join('')).toContain('有且只有一个')
  })

  it('不能只有序号而没有非空文本块', () => {
    const onlyNum: Block[] = [{ type: 'number' }]
    expect(validateBlocks(onlyNum).join('')).toContain('不能只由序号')
    const blankText: Block[] = [{ type: 'text', value: '   ' }, { type: 'number' }]
    expect(validateBlocks(blankText).join('')).toContain('不能只由序号')
  })

  it('块数量限制在 1–50 之间', () => {
    expect(validateBlocks([]).join('')).toContain('1–50')
    const many: Block[] = [{ type: 'number' }, { type: 'text', value: '文' }]
    for (let i = 0; i < 50; i++) many.push({ type: 'text', value: '文' })
    expect(validateBlocks(many).join('')).toContain('1–50')
  })

  it('单文本块不能超过 100 个 Unicode 字符（Emoji 代理对按 1 字符计）', () => {
    const okBlocks: Block[] = [{ type: 'text', value: '😀'.repeat(100) }, { type: 'number' }]
    expect(validateBlocks(okBlocks)).toEqual([])
    const tooLong: Block[] = [{ type: 'text', value: '字'.repeat(101) }, { type: 'number' }]
    expect(validateBlocks(tooLong).join('')).toContain('100')
  })
})
