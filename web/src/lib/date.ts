export interface DateParts {
  year: number
  month: number // 1-12
  day: number // 1-31
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function isValidDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1 || year > 9999 || month < 1 || month > 12) return false
  return day >= 1 && day <= daysInMonth(year, month)
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

export function formatISODate(year: number, month: number, day: number): string {
  const ys = String(year)
  return (ys.length < 4 ? '0000'.slice(0, 4 - ys.length) + ys : ys) + '-' + pad2(month) + '-' + pad2(day)
}

/** 严格解析 YYYY-MM-DD，拒绝 2026-02-31 之类的浏览器自动进位日期；按本地时区年月日处理，不做 UTC 偏移。 */
export function parseISODate(value: string | undefined | null): DateParts | null {
  if (!value) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  return isValidDateParts(year, month, day) ? { year, month, day } : null
}

/**
 * 支持手工输入 YYYY-MM-DD / YYYY-M-D / YYYY/M/D / YYYYMMDD；非法值返回 null，空串返回 ''。
 */
export function normalizeDateInput(raw: string): string | null {
  const s = (raw || '').trim()
  if (!s) return ''
  let y: number, m: number, d: number
  let m1 = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s)
  if (m1) {
    y = Number(m1[1]); m = Number(m1[2]); d = Number(m1[3])
  } else if (/^\d{8}$/.test(s)) {
    y = Number(s.slice(0, 4)); m = Number(s.slice(4, 6)); d = Number(s.slice(6, 8))
  } else {
    return null
  }
  return isValidDateParts(y, m, d) ? formatISODate(y, m, d) : null
}

export function todayISO(): string {
  const now = new Date()
  return formatISODate(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta
  return { year: Math.floor(total / 12), month: (total % 12) + 1 }
}

export function shiftDateISO(iso: string, days: number): string {
  const p = parseISODate(iso) || parseISODate(todayISO())!
  const dt = new Date(p.year, p.month - 1, p.day + days, 12, 0, 0)
  return formatISODate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate())
}

export interface CalendarCell {
  iso: string
  day: number
}

/** 周一开头的固定 6×7 日历矩阵（前后补空位保持弹层高度稳定，不产生跨月跳动）。 */
export function buildCalendarCells(year: number, month: number): Array<CalendarCell | null> {
  const first = new Date(year, month - 1, 1, 12, 0, 0)
  const lead = (first.getDay() + 6) % 7
  const count = daysInMonth(year, month)
  const cells: Array<CalendarCell | null> = []
  for (let i = 0; i < lead; i++) cells.push(null)
  for (let d = 1; d <= count; d++) cells.push({ iso: formatISODate(year, month, d), day: d })
  while (cells.length < 42) cells.push(null)
  return cells.slice(0, 42)
}
