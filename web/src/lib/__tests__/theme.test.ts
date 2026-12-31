import { describe, expect, it } from 'vitest'
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  buildAccentPaletteBundle,
  contrastRatio,
  hexToHsv,
  hsvToHex,
  normalizeHexColor,
  rgbToHex,
} from '../theme'

function overHex(bgHex: string, color: string): string {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(color || '')
  if (!m) return color
  const a = m[4] === undefined ? 1 : Number(m[4])
  const br = parseInt(bgHex.slice(1, 3), 16), bg = parseInt(bgHex.slice(3, 5), 16), bb = parseInt(bgHex.slice(5, 7), 16)
  return rgbToHex({
    r: Number(m[1]) * a + br * (1 - a),
    g: Number(m[2]) * a + bg * (1 - a),
    b: Number(m[3]) * a + bb * (1 - a),
  })
}

describe('主题色与对比度自动校准', () => {
  it('规范化 3/6 位 hex（大小写、无 #、空格）并拒绝非法值', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc')
    expect(normalizeHexColor(' 2563EB ')).toBe('#2563eb')
    expect(normalizeHexColor('xyz')).toBeNull()
    expect(normalizeHexColor('#12345')).toBeNull()
  })

  it('默认政务蓝保持原有精确色板', () => {
    const b = buildAccentPaletteBundle(DEFAULT_ACCENT)
    expect(b.light['--primary-btn-bg']).toBe('#2563eb')
    expect(b.light['--primary']).toBe('#1d4ed8')
    expect(b.dark['--primary-btn-bg']).toBe('#60a5fa')
    expect(b.dark['--primary-btn-fg']).toBe('#0b172a')
  })

  it('所有预设与极端自定义色在浅/深模式下关键文本与按钮对比度均 ≥4.5', () => {
    const colors = ACCENT_PRESETS.map((p) => p.color).concat(['#f59e0b', '#ffffff', '#000000', '#ff00ff'])
    for (const c of colors) {
      const b = buildAccentPaletteBundle(c)
      const checks = [
        contrastRatio(overHex('#ffffff', b.light['--primary-btn-bg']), overHex('#ffffff', b.light['--primary-btn-fg'])),
        contrastRatio(b.light['--primary'], overHex('#ffffff', b.light['--primary-soft'])),
        contrastRatio(b.light['--badge-primary-fg'], overHex('#ffffff', b.light['--badge-primary-bg'])),
        contrastRatio(overHex('#0b172a', b.dark['--primary-btn-bg']), overHex('#0b172a', b.dark['--primary-btn-fg'])),
        contrastRatio(b.dark['--primary'], overHex('#161b26', b.dark['--primary-soft'])),
        contrastRatio(b.dark['--badge-primary-fg'], overHex('#161b26', b.dark['--badge-primary-bg'])),
      ]
      for (const ratio of checks) expect(ratio).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('HSV 与 HEX 双向转换可逆（±1 色阶）', () => {
    for (const hex of ['#2563eb', '#f59e0b', '#18a999', '#7c3aed']) {
      const hsv = hexToHsv(hex)
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(hex)
    }
  })
})
