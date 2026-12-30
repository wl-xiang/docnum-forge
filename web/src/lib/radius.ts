/**
 * §7.4.4 同心嵌套圆角公式：
 *   inner = max(0, outer - padding - border)
 *   inner = min(inner, min(width, height) / 2)   （若传入组件宽高）
 */
export function nestedRadius(outer: number, padding: number, border = 1, width?: number, height?: number): number {
  let inner = Math.max(0, outer - padding - border)
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    inner = Math.min(inner, Math.min(width, height) / 2)
  }
  return inner
}
