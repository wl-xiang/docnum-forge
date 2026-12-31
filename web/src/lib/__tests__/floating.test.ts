import { describe, expect, it } from 'vitest'
import { computeFloatingPosition } from '../floating'

describe('computeFloatingPosition（Portal 浮层防裁切与碰撞翻转）', () => {
  const baseAnchor = { top: 100, bottom: 136, left: 100, right: 300, width: 200, height: 36 }

  it('常规下方展开且宽度跟随触发器', () => {
    const p = computeFloatingPosition({ anchor: baseAnchor, menuWidth: 380, menuHeight: 240, viewportWidth: 1500, viewportHeight: 940 })
    expect(p.placement).toBe('bottom')
    expect(p.top).toBe(142)
    expect(p.left).toBe(100)
    expect(p.width).toBe(200)
    expect(p.maxHeight).toBe(264) // cap=264，实际元素按内容 240px 自然收缩
  })

  it('内容高度小于空间上限时 maxHeight 取可用空间上限，允许子面板后续自然展开', () => {
    const p = computeFloatingPosition({ anchor: baseAnchor, menuWidth: 336, menuHeight: 348, viewportWidth: 1500, viewportHeight: 940, matchWidth: false, minWidth: 336, maxMenuHeight: 640 })
    expect(p.placement).toBe('bottom')
    expect(p.maxHeight).toBe(640) // min(cap=640, sideSpace≈790) 而不是把浮层封顶在初始 348px
    // 上方翻转时短菜单按实际内容高度贴齐锚点上缘
    const low = computeFloatingPosition({ anchor: { top: 860, bottom: 896, left: 100, right: 300, width: 200, height: 36 }, menuWidth: 200, menuHeight: 200, viewportWidth: 1500, viewportHeight: 940, preferred: 'bottom', gap: 6, margin: 8 })
    expect(low.placement).toBe('top')
    expect(low.top).toBe(860 - 6 - 200)
  })

  it('底部空间不足且上方更宽裕时翻转到上方', () => {
    const anchor = { ...baseAnchor, top: 860, bottom: 896 }
    const p = computeFloatingPosition({ anchor, menuWidth: 200, menuHeight: 260, viewportWidth: 1500, viewportHeight: 940, gap: 6 })
    expect(p.placement).toBe('top')
    expect(p.top + 220).toBeLessThanOrEqual(anchor.top - 5) // estimated menu 高度完整放下，顶边更高
    expect(p.top).toBeGreaterThanOrEqual(8)
  })

  it('右端触发器与自定义宽度浮层水平钳制不越界，end 对齐右缘', () => {
    const anchor = { ...baseAnchor, left: 1400, right: 1480, width: 80 }
    const p = computeFloatingPosition({
      anchor, menuWidth: 300, menuHeight: 380, viewportWidth: 1500, viewportHeight: 940,
      matchWidth: false, minWidth: 300, align: 'end', gap: 6,
    })
    expect(p.width).toBe(300)
    expect(p.left).toBe(anchor.right - 300)
    expect(p.left + p.width).toBe(anchor.right)
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(940 - 8)
  })

  it('极小视口仍保证 maxHeight 不撑破视口', () => {
    const anchor = { top: 40, bottom: 76, left: 10, right: 110, width: 100, height: 36 }
    const p = computeFloatingPosition({ anchor, menuWidth: 200, menuHeight: 400, viewportWidth: 300, viewportHeight: 220 })
    expect(p.top).toBeGreaterThanOrEqual(8)
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(220 - 8 + 0.01)
  })
})
