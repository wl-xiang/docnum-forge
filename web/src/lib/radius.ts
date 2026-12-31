/**
 * 相邻嵌套圆角计算（同心优先 + 光学校正分段过渡）。
 *
 * 参数口径：
 * - R：父容器外圆角；B：子组件独立使用时的圆角。
 * - border：父容器内描边宽度；padding：父容器内间距（沿直边）。
 * - d（沿直边从父子两条外缘量得的距离）= border + padding。
 * - measuredD：若现场已直接量得总距 d，则优先使用 measuredD，描边绝不重复计入。
 * - 仅对相邻、两侧等距的内圆角调用；非等距角或独立胶囊由 preserveShape 保留 B/原形状。
 */
export interface NestedRadiusOptions {
  R: number
  B: number
  border?: number
  padding?: number
  measuredD?: number
  width?: number
  height?: number
  preserveShape?: boolean
}

export function computeNestedRadius(options: NestedRadiusOptions): number {
  const R = Math.max(0, Number(options.R) || 0)
  const B = Math.max(0, Number(options.B) || 0)
  const border = options.border === undefined ? 0 : Math.max(0, Number(options.border) || 0)
  const padding = options.padding === undefined ? 0 : Math.max(0, Number(options.padding) || 0)
  const d = options.measuredD !== undefined
    ? Math.max(0, Number(options.measuredD) || 0)
    : border + padding

  let r: number
  if (options.preserveShape) {
    r = B
  } else if (d <= 0.5 * R) {
    // 紧邻：两道弧共用圆心（等距偏移曲线）
    r = R - d
  } else if (d <= 1.25 * R) {
    r = 0.5 * R
  } else if (d < 2 * R) {
    const t = (d - 1.25 * R) / (0.75 * R)
    r = 0.5 * R + (B - 0.5 * R) * t
  } else {
    r = B
  }

  // 按组件短边的一半限制最大半径（提供的正尺寸中取最小值，未提供则不凭空假设）。
  const dims = [options.width, options.height].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
  if (dims.length > 0) {
    r = Math.min(r, Math.min.apply(Math, dims) / 2)
  }
  return Math.max(0, r)
}

/** CSS 像素格式化：最多保留 2 位小数，去除无意义尾随 0。 */
export function radiusPx(value: number): string {
  return String(Number(value.toFixed(2))) + 'px'
}

/**
 * 四角内边距已知场景：topInset/rightInset/bottomInset/leftInset 为不含 border 的内间距，
 * d = border + inset。两侧不等距的角直接保留独立 B（preserveShape）。若已直接量得父子外缘总距，
 * 请改用 computeNestedRadius({ measuredD }) 以免重复加 border。
 * 重复列表项为保证选中轮廓一致应使用统一侧向 inset 计算，不调用本函数。
 */
export function computeCornerRadii(options: {
  R: number
  B: number
  border?: number
  topInset?: number
  rightInset?: number
  bottomInset?: number
  leftInset?: number
}): { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number } {
  const border = options.border === undefined ? 0 : options.border
  const top = options.topInset === undefined ? 0 : options.topInset
  const right = options.rightInset === undefined ? 0 : options.rightInset
  const bottom = options.bottomInset === undefined ? 0 : options.bottomInset
  const left = options.leftInset === undefined ? 0 : options.leftInset
  const calc = (a: number, b: number) =>
    Math.abs(a - b) < 0.01
      ? computeNestedRadius({ R: options.R, B: options.B, measuredD: border + (a + b) / 2 })
      : computeNestedRadius({ R: options.R, B: options.B, preserveShape: true })
  return {
    topLeft: calc(top, left),
    topRight: calc(top, right),
    bottomRight: calc(bottom, right),
    bottomLeft: calc(bottom, left),
  }
}
