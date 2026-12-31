import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { computeCornerRadii, computeNestedRadius, radiusPx } from '../radius'

describe('computeNestedRadius（用户指定同心/光学校正规则）', () => {
  it('d ≤ 0.5R：紧邻共圆心 r = R - d（含 0.5R 边界）', () => {
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 0 })).toBe(15)
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 7 })).toBe(8) // d=8 = 0.5R
    expect(computeNestedRadius({ R: 12, B: 6, border: 1, padding: 4 })).toBe(7) // 下拉菜单项
  })

  it('0.5R < d ≤ 1.25R：平台段保持 0.5R', () => {
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 8 })).toBe(8) // d=9
    expect(computeNestedRadius({ R: 16, B: 20, border: 1, padding: 19 })).toBe(8) // d=20 = 1.25R
    expect(computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 })).toBe(6) // 侧栏项/块芯片/设置浮层内控件
  })

  it('1.25R < d < 2R：从 0.5R 线性过渡到 B；d ≥ 2R 保持 B', () => {
    // R=16, 0.5R=8, 区间 [20, 32]，d=26 正好中点
    expect(computeNestedRadius({ R: 16, B: 16, border: 1, padding: 25 })).toBeCloseTo(12, 6)
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 20 })).toBeCloseTo(8.333333, 4)
    // chip 内子控件：父 R=6（修正后的 chip），B=8，d=1+8=9，落在 (7.5, 12) 过渡段 t=1/3
    expect(computeNestedRadius({ R: 6, B: 8, border: 1, padding: 8 })).toBeCloseTo(4.6666667, 5)
    expect(radiusPx(computeNestedRadius({ R: 6, B: 8, border: 1, padding: 8 }))).toBe('4.67px')
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 31 })).toBe(12) // d=32 = 2R
    expect(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 60 })).toBe(12)
  })

  it('已量到总距 d 时描边只计一次；保留短边一半上限与非等距/胶囊形状约束', () => {
    expect(computeNestedRadius({ R: 20, B: 8, border: 4, padding: 6, measuredD: 10 })).toBe(10) // d=10=0.5R，不再加 border
    expect(computeNestedRadius({ R: 16, B: 20, border: 1, padding: 0, width: 100, height: 12 })).toBe(6)
    expect(computeNestedRadius({ R: 12, B: 999, border: 1, padding: 4, preserveShape: true })).toBe(999)
    // 非等距角：构建画布上方有工具栏，顶距远大于左右内距 -> 保留独立 B=12
    expect(computeNestedRadius({ R: 16, B: 12, preserveShape: true })).toBe(12)
    // 胶囊头像/开关轨道短边一半封顶
    expect(computeNestedRadius({ R: 16, B: 999, width: 30, height: 30 })).toBeLessThanOrEqual(15)

    const corners = computeCornerRadii({ R: 16, B: 8, border: 1, topInset: 12, leftInset: 12, rightInset: 30 })
    expect(corners.topLeft).toBe(8)
    expect(corners.topRight).toBe(8)
  })

  it('关键设计配对的数值与 radiusPx 格式化', () => {
    const pairs = {
      navItem: computeNestedRadius({ R: 16, B: 8, border: 1, padding: 12 }),
      popoverInner: computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 }),
      menuItem: computeNestedRadius({ R: 12, B: 6, border: 1, padding: 4 }),
      tabItem: computeNestedRadius({ R: 12, B: 8, border: 1, padding: 2 }),
      calendarDay: computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 }),
      tableHeaderInner: computeNestedRadius({ R: 12, B: 8, border: 1, padding: 0 }),
      chip: computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 }),
      chipControl: computeNestedRadius({ R: 6, B: 8, border: 1, padding: 8 }),
      chipBadge: computeNestedRadius({ R: 6, B: 6, border: 1, padding: 8 }),
    }
    expect({ ...pairs, chipControl: 0 }).toEqual({
      navItem: 8,
      popoverInner: 6,
      menuItem: 7,
      tabItem: 9,
      calendarDay: 6,
      tableHeaderInner: 11,
      chip: 6,
      chipControl: 0,
      chipBadge: 4,
    })
    expect(pairs.chipControl).toBeCloseTo(14 / 3, 12)
    expect(radiusPx(pairs.chipControl)).toBe('4.67px')
    expect(radiusPx(pairs.chipBadge)).toBe('4px')
  })

  it('index.css 中的派生圆角变量与公式计算结果一致（误差 ≤0.01px）', () => {
    const css = fs.readFileSync(new URL('../../styles/index.css', import.meta.url), 'utf8')
    const expected: Record<string, number> = {
      // 卡片 → 内表面：父 R=16、内间距 16、描边 1 → d=17 → 0.5R 平台段 = 8
      '--r-card-inner': computeNestedRadius({ R: 16, B: 12, border: 1, padding: 16 }),
      '--r-nav-item': computeNestedRadius({ R: 16, B: 8, border: 1, padding: 12 }),
      '--r-popover-inner': computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 }),
      '--r-menu-item': computeNestedRadius({ R: 12, B: 6, border: 1, padding: 4 }),
      '--r-tab-item': computeNestedRadius({ R: 12, B: 8, border: 1, padding: 2 }),
      '--r-calendar-day': computeNestedRadius({ R: 12, B: 8, border: 1, padding: 12 }),
      '--r-chip-radius': computeNestedRadius({ R: 8, B: 8, border: 1, padding: 12 }),
      '--r-chip-control': computeNestedRadius({ R: 6, B: 8, border: 1, padding: 8 }),
      '--r-chip-badge': computeNestedRadius({ R: 6, B: 6, border: 1, padding: 8 }),
      '--r-table-header-inner': computeNestedRadius({ R: 12, B: 8, border: 1, padding: 0 }),
    }
    for (const [token, value] of Object.entries(expected)) {
      const m = new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*([0-9.]+)px').exec(css)
      expect(m, token + ' 应为纯 px 数值').not.toBeNull()
      expect(Math.abs(Number(m![1]) - value)).toBeLessThanOrEqual(0.01)
    }
    // 构建画布嵌在 modal-panel 内：父 R=16、内间距 16、描边 1 -> d=17 平台段 -> 0.5R=8
    const canvas = /--r-builder-canvas:\s*([0-9.]+)px/.exec(css)
    expect(canvas && Number(canvas[1])).toBe(computeNestedRadius({ R: 16, B: 12, border: 1, padding: 16 }))
  })

  it('卡片内距全局统一为 16px：保证「卡片 → 内表面」的 d 恒为 17，内圆角稳定落在 0.5R=8', () => {
    const css = fs.readFileSync(new URL('../../styles/index.css', import.meta.url), 'utf8')
    // 不允许再出现 20/24/32/40px 的卡片内距变体，否则同一角色的内表面圆角会分裂成多种取值
    expect(css).not.toMatch(/\.card-pad-6\b/)
    expect(css).not.toMatch(/\.card-pad-8\b/)
    expect(css).not.toMatch(/\.card-pad-10\b/)
    const padded = /\.card-padded\s*\{[^}]*padding:\s*var\(--s-4\)/.exec(css)
    const pad4 = /\.card-pad-4\s*\{[^}]*padding:\s*var\(--s-4\)/.exec(css)
    expect(padded).not.toBeNull()
    expect(pad4).not.toBeNull()
    // 卡片内表面统一走 0.5R 平台段
    const inner = computeNestedRadius({ R: 16, B: 12, border: 1, padding: 16 })
    expect(inner).toBe(8)
  })
})
