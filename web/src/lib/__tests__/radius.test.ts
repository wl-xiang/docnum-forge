import { describe, expect, it } from 'vitest'
import { nestedRadius } from '../radius'

describe('nestedRadius (§7.4.4 同心嵌套圆角)', () => {
  it('匹配计划书 §7.4.4 表格全部 4 个示例', () => {
    expect(nestedRadius(16, 20, 1)).toBe(0) // 卡片 → 内部容器
    expect(nestedRadius(20, 12, 1)).toBe(7) // 卡片 → 内部容器
    expect(nestedRadius(12, 0, 1)).toBe(11) // 表格外框 → 表头
    expect(nestedRadius(16, 16, 1)).toBe(0) // 弹窗 → 内容区
  })

  it('内层圆角不为负数', () => {
    expect(nestedRadius(4, 20, 1)).toBe(0)
    expect(nestedRadius(0, 0, 0)).toBe(0)
  })

  it('默认边框宽度为 1，显式传 border=0 时不扣边框', () => {
    expect(nestedRadius(12, 4)).toBe(7)
    expect(nestedRadius(12, 4, 0)).toBe(8)
  })

  it('内层圆角不超过组件短边的一半（短边为高度）', () => {
    // outer=20, pad=2, border=1 -> 17；组件高 20 -> 短边一半为 10
    expect(nestedRadius(20, 2, 1, 100, 20)).toBe(10)
    // 组件宽 24、高 80 -> 短边一半 12
    expect(nestedRadius(30, 2, 1, 24, 80)).toBe(12)
  })

  it('短边足够大时保留公式计算值（不强制缩小）', () => {
    expect(nestedRadius(20, 12, 1, 400, 200)).toBe(7)
  })
})
