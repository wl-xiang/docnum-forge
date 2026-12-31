import { describe, expect, it } from 'vitest'
import { buildCalendarCells, formatISODate, normalizeDateInput, parseISODate, shiftDateISO, shiftMonth, todayISO } from '../date'

describe('date helpers（本地时区，无 UTC 偏移）', () => {
  it('严格解析真实日历日期并拒绝进位非法日期', () => {
    expect(parseISODate('2026-12-31')).toEqual({ year: 2026, month: 12, day: 31 })
    expect(parseISODate('2026-02-29')).toBeNull()
    expect(parseISODate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 })
    expect(parseISODate('2026-04-31')).toBeNull()
    expect(parseISODate('2026-13-01')).toBeNull()
  })

  it('格式化与宽松键盘输入归一化', () => {
    expect(formatISODate(7, 3, 4)).toBe('0007-03-04')
    expect(normalizeDateInput('')).toBe('')
    expect(normalizeDateInput('2026/12/31')).toBe('2026-12-31')
    expect(normalizeDateInput('2026-1-5')).toBe('2026-01-05')
    expect(normalizeDateInput('20261231')).toBe('2026-12-31')
    expect(normalizeDateInput('2026-02-30')).toBeNull()
    expect(normalizeDateInput('abcd')).toBeNull()
  })

  it('月份平移跨年和日期加减不跨时区漂移', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 })
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 })
    expect(shiftDateISO('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDateISO('2026-03-01', -1)).toBe('2026-02-28')
    expect(parseISODate(todayISO())).not.toBeNull()
  })

  it('日历矩阵固定 42 格、周一开头且每天只出现一次', () => {
    const cells = buildCalendarCells(2026, 12)
    expect(cells).toHaveLength(42)
    // 2026-12-01 是星期二，周一开头的索引 1 应为 1 号
    expect(cells[0]).toBeNull()
    expect(cells[1]).toEqual({ iso: '2026-12-01', day: 1 })
    expect(cells.filter(Boolean)).toHaveLength(31)
  })
})
