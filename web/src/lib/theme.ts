export type ThemeMode = 'system' | 'light' | 'dark'

const THEME_KEY = 'docnum.theme'
export const ACCENT_STORAGE_KEY = 'docnum.accent'
const ACCENT_PALETTE_STORAGE_KEY = 'docnum.accentPalette'
const ACCENT_EVENT = 'docnum:accent-change'
const THEME_EVENT = 'docnum:theme-change'

export const DEFAULT_ACCENT = '#2563eb'

export interface AccentPreset {
  id: string
  name: string
  color: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'blue', name: '政务蓝', color: '#2563eb' },
  { id: 'indigo', name: '黛蓝紫', color: '#4f46e5' },
  { id: 'teal', name: '青碧绿', color: '#0f766e' },
  { id: 'green', name: '松柏绿', color: '#15803d' },
  { id: 'crimson', name: '朱砂红', color: '#dc2626' },
  { id: 'slate', name: '玄青灰', color: '#475569' },
]

export const ACCENT_CSS_VARS = [
  '--primary',
  '--primary-hover',
  '--primary-soft',
  '--primary-ring',
  '--primary-btn-bg',
  '--primary-btn-bg-hover',
  '--primary-btn-fg',
  '--badge-primary-fg',
  '--badge-primary-bg',
  '--row-hover',
  '--glow-1',
  '--glow-2',
  '--glow-3',
  '--glow-1-end',
  '--glow-2-end',
  '--page-gradient',
] as const

export type AccentCssVar = (typeof ACCENT_CSS_VARS)[number]
export type AccentPalette = Record<AccentCssVar, string>

export interface StoredAccentPalette {
  color: string
  light: AccentPalette
  dark: AccentPalette
}

export interface RGB { r: number; g: number; b: number }
export interface HSL { h: number; s: number; l: number }
export interface HSV { h: number; s: number; v: number }

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function normalizeHexColor(input: string | null | undefined): string | null {
  if (!input) return null
  const s = input.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return ('#' + s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2)).toLowerCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) return '#' + s.toLowerCase()
  return null
}

export function hexToRgb(input: string): RGB | null {
  const hex = normalizeHexColor(input)
  if (!hex) return null
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  }
}

export function rgbToHex(rgb: RGB): string {
  const to = (v: number) => {
    const n = Math.round(clamp(v, 0, 255))
    return (n < 16 ? '0' : '') + n.toString(16)
  }
  return '#' + to(rgb.r) + to(rgb.g) + to(rgb.b)
}

export function rgbToHsl(rgb: RGB): HSL {
  const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return { h: (h * 60) % 360, s, l }
}

export function hslToRgb(hsl: HSL): RGB {
  const h = ((hsl.h % 360) + 360) % 360 / 360
  const s = clamp(hsl.s, 0, 1)
  const l = clamp(hsl.l, 0, 1)
  if (s === 0) {
    const v = Math.round(l * 255)
    return { r: v, g: v, b: v }
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let x = t
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  }
}

export function hexToHsv(input: string): HSV {
  const rgb = hexToRgb(input) || { r: 37, g: 99, b: 235 }
  const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
  }
  return { h, s: max === 0 ? 0 : (d / max) * 100, v: max * 100 }
}

export function hsvToHex(h: number, s: number, v: number): string {
  const hh = ((h % 360) + 360) % 360
  const ss = clamp(s, 0, 100) / 100
  const vv = clamp(v, 0, 100) / 100
  const c = vv * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = vv - c
  let r = 0, g = 0, b = 0
  if (hh < 60) { r = c; g = x }
  else if (hh < 120) { r = x; g = c }
  else if (hh < 180) { g = c; b = x }
  else if (hh < 240) { g = x; b = c }
  else if (hh < 300) { r = x; b = c }
  else { r = c; b = x }
  return rgbToHex({ r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 })
}

export function relativeLuminance(rgb: RGB): number {
  const f = (v: number) => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(rgb.r) + 0.7152 * f(rgb.g) + 0.0722 * f(rgb.b)
}

export function contrastRatio(a: string, b: string): number {
  const ra = hexToRgb(a), rb = hexToRgb(b)
  if (!ra || !rb) return 0
  const la = relativeLuminance(ra), lb = relativeLuminance(rb)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

export function mixHex(baseHex: string, overlayHex: string, overlayAmount: number): string {
  const a = hexToRgb(baseHex) || { r: 255, g: 255, b: 255 }
  const b = hexToRgb(overlayHex) || a
  const t = clamp(overlayAmount, 0, 1)
  return rgbToHex({ r: a.r * (1 - t) + b.r * t, g: a.g * (1 - t) + b.g * t, b: a.b * (1 - t) + b.b * t })
}

function rgba(hex: string, alpha: number): string {
  const c = hexToRgb(hex) || { r: 37, g: 99, b: 235 }
  return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + alpha + ')'
}

function shiftLightness(hex: string, delta: number): string {
  const rgb = hexToRgb(hex)!
  const hsl = rgbToHsl(rgb)
  return rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: clamp(hsl.l + delta, 0, 1) }))
}

function rotateHue(hex: string, degrees: number, satScale = 1): string {
  const rgb = hexToRgb(hex)!
  const hsl = rgbToHsl(rgb)
  return rgbToHex(hslToRgb({ h: (hsl.h + degrees + 360) % 360, s: clamp(hsl.s * satScale, 0.2, 1), l: hsl.l }))
}

function adjustLightnessUntil(hex: string, direction: 1 | -1, predicate: (candidate: string) => boolean): string {
  let current = normalizeHexColor(hex) || DEFAULT_ACCENT
  for (let i = 0; i < 100; i++) {
    if (predicate(current)) return current
    current = shiftLightness(current, direction * 0.01)
  }
  return current
}

function defaultPalette(resolved: 'light' | 'dark'): AccentPalette {
  if (resolved === 'light') {
    return {
      '--primary': '#1d4ed8',
      '--primary-hover': '#1e40af',
      '--primary-soft': 'rgba(37, 99, 235, 0.10)',
      '--primary-ring': 'rgba(37, 99, 235, 0.22)',
      '--primary-btn-bg': '#2563eb',
      '--primary-btn-bg-hover': '#1d4ed8',
      '--primary-btn-fg': '#ffffff',
      '--badge-primary-fg': '#1d4ed8',
      '--badge-primary-bg': '#dbeafe',
      '--row-hover': 'rgba(37, 99, 235, 0.06)',
      '--glow-1': 'rgba(59, 130, 246, 0.22)',
      '--glow-2': 'rgba(99, 102, 241, 0.16)',
      '--glow-3': 'rgba(14, 165, 233, 0.16)',
      '--glow-1-end': 'rgba(59, 130, 246, 0)',
      '--glow-2-end': 'rgba(99, 102, 241, 0)',
      '--page-gradient': 'linear-gradient(135deg, #f5f7fb 0%, #eef2f9 45%, #e8eef8 100%)',
    }
  }
  return {
    '--primary': '#60a5fa',
    '--primary-hover': '#93c5fd',
    '--primary-soft': 'rgba(96, 165, 250, 0.14)',
    '--primary-ring': 'rgba(96, 165, 250, 0.28)',
    '--primary-btn-bg': '#60a5fa',
    '--primary-btn-bg-hover': '#93c5fd',
    '--primary-btn-fg': '#0b172a',
    '--badge-primary-fg': '#93c5fd',
    '--badge-primary-bg': 'rgba(59, 130, 246, 0.20)',
    '--row-hover': 'rgba(96, 165, 250, 0.10)',
    '--glow-1': 'rgba(96, 165, 250, 0.09)',
    '--glow-2': 'rgba(129, 140, 248, 0.08)',
    '--glow-3': 'rgba(56, 189, 248, 0.07)',
    '--glow-1-end': 'rgba(96, 165, 250, 0)',
    '--glow-2-end': 'rgba(129, 140, 248, 0)',
    '--page-gradient': 'linear-gradient(135deg, #0b0f17 0%, #101725 45%, #131b2b 100%)',
  }
}

/** 任意合法主题色自动派生全套语义色，并保证按钮文字、正文主题色、徽标配对 WCAG >= 4.5（目标 >=4.8）。 */
export function deriveAccentPalette(inputHex: string, resolved: 'light' | 'dark'): AccentPalette {
  const base = normalizeHexColor(inputHex) || DEFAULT_ACCENT
  if (base === DEFAULT_ACCENT) return defaultPalette(resolved)

  const hue2 = rotateHue(base, 30, 0.9)
  const hue3 = rotateHue(base, -26, 0.95)

  if (resolved === 'light') {
    const btnBg = adjustLightnessUntil(base, -1, (c) => contrastRatio(c, '#ffffff') >= 4.7)
    const btnBgHover = adjustLightnessUntil(btnBg, -1, (c) => contrastRatio(c, '#ffffff') >= 6.2)
    const softBg = mixHex('#ffffff', base, 0.11)
    const badgeBg = mixHex('#ffffff', base, 0.14)
    const primary = adjustLightnessUntil(base, -1, (c) =>
      contrastRatio(c, '#ffffff') >= 5.4 && contrastRatio(c, softBg) >= 4.8
    )
    const primaryHover = adjustLightnessUntil(primary, -1, (c) => contrastRatio(c, softBg) >= 6.4)
    const badgeFg = adjustLightnessUntil(base, -1, (c) => contrastRatio(c, badgeBg) >= 4.8)

    return {
      '--primary': primary,
      '--primary-hover': primaryHover,
      '--primary-soft': softBg,
      '--primary-ring': rgba(base, 0.24),
      '--primary-btn-bg': btnBg,
      '--primary-btn-bg-hover': btnBgHover,
      '--primary-btn-fg': '#ffffff',
      '--badge-primary-fg': badgeFg,
      '--badge-primary-bg': badgeBg,
      '--row-hover': rgba(base, 0.06),
      '--glow-1': rgba(base, 0.18),
      '--glow-2': rgba(hue2, 0.13),
      '--glow-3': rgba(hue3, 0.13),
      '--glow-1-end': rgba(base, 0),
      '--glow-2-end': rgba(hue2, 0),
      '--page-gradient': 'linear-gradient(135deg, ' + mixHex('#f5f7fb', base, 0.03) + ' 0%, ' + mixHex('#eef2f9', base, 0.05) + ' 45%, ' + mixHex('#e8eef8', hue2, 0.06) + ' 100%)',
    }
  }

  const ink = '#0b172a'
  const surface = '#161b26'
  const btnBg = adjustLightnessUntil(base, 1, (c) => contrastRatio(c, ink) >= 5.4)
  const btnBgHover = adjustLightnessUntil(btnBg, 1, (c) => contrastRatio(c, ink) >= 7)
  const softBg = mixHex(surface, base, 0.18)
  const badgeBg = mixHex(surface, base, 0.24)
  const primaryBase = adjustLightnessUntil(base, 1, (c) =>
    contrastRatio(c, surface) >= 6 && contrastRatio(c, '#0d121c') >= 6
  )
  const primary = adjustLightnessUntil(primaryBase, 1, (c) => contrastRatio(c, softBg) >= 4.8)
  const primaryHover = adjustLightnessUntil(primary, 1, (c) => contrastRatio(c, surface) >= 9)
  const badgeFg = adjustLightnessUntil(base, 1, (c) => contrastRatio(c, badgeBg) >= 4.8)

  return {
    '--primary': primary,
    '--primary-hover': primaryHover,
    '--primary-soft': softBg,
    '--primary-ring': rgba(primary, 0.32),
    '--primary-btn-bg': btnBg,
    '--primary-btn-bg-hover': btnBgHover,
    '--primary-btn-fg': ink,
    '--badge-primary-fg': badgeFg,
    '--badge-primary-bg': badgeBg,
    '--row-hover': rgba(primary, 0.10),
    '--glow-1': rgba(btnBg, 0.09),
    '--glow-2': rgba(rotateHue(btnBg, 30), 0.08),
    '--glow-3': rgba(rotateHue(btnBg, -24), 0.07),
    '--glow-1-end': rgba(btnBg, 0),
    '--glow-2-end': rgba(rotateHue(btnBg, 30), 0),
    '--page-gradient': 'linear-gradient(135deg, ' + mixHex('#0b0f17', primary, 0.02) + ' 0%, ' + mixHex('#101725', primary, 0.03) + ' 45%, ' + mixHex('#131b2b', btnBg, 0.04) + ' 100%)',
  }
}

export function buildAccentPaletteBundle(inputHex: string): StoredAccentPalette {
  const color = normalizeHexColor(inputHex) || DEFAULT_ACCENT
  return { color, light: deriveAccentPalette(color, 'light'), dark: deriveAccentPalette(color, 'dark') }
}

function readStoredBundle(): StoredAccentPalette | null {
  try {
    const raw = localStorage.getItem(ACCENT_PALETTE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredAccentPalette
    const hex = normalizeHexColor(parsed && parsed.color)
    if (!hex || parsed.color !== hex || !parsed.light || !parsed.dark) return null
    return parsed
  } catch (e) {
    return null
  }
}

export function getAccentColor(): string {
  try {
    const saved = normalizeHexColor(localStorage.getItem(ACCENT_STORAGE_KEY))
    if (saved) return saved
  } catch (e) {
    // ignore storage errors
  }
  return DEFAULT_ACCENT
}

export function getAccentPalette(colorHex?: string, resolved?: 'light' | 'dark'): AccentPalette {
  const hex = normalizeHexColor(colorHex || getAccentColor()) || DEFAULT_ACCENT
  const mode = resolved || resolveTheme(getThemeMode())
  const bundle = readStoredBundle()
  if (bundle && bundle.color === hex) return bundle[mode]
  return deriveAccentPalette(hex, mode)
}

export function applyAccentVars(colorHex: string, resolved: 'light' | 'dark', bundle?: StoredAccentPalette): void {
  if (typeof document === 'undefined') return
  const normalized = normalizeHexColor(colorHex) || DEFAULT_ACCENT
  const usableBundle = bundle && bundle.color === normalized ? bundle : undefined
  const palette = usableBundle ? usableBundle[resolved] : getAccentPalette(normalized, resolved)
  const el = document.documentElement
  for (let i = 0; i < ACCENT_CSS_VARS.length; i++) {
    const key = ACCENT_CSS_VARS[i]
    el.style.setProperty(key, palette[key])
  }
  const preset = ACCENT_PRESETS.filter((p) => p.color === normalized)[0]
  el.setAttribute('data-accent', preset ? preset.id : 'custom')
  el.setAttribute('data-accent-color', normalized)
}

export function setAccentColor(inputHex: string): string {
  const hex = normalizeHexColor(inputHex)
  if (!hex) throw new Error('无效的主题色：请输入 6 位十六进制颜色，例如 #2563eb')
  const bundle = buildAccentPaletteBundle(hex)
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, hex)
    localStorage.setItem(ACCENT_PALETTE_STORAGE_KEY, JSON.stringify(bundle))
  } catch (e) {
    // ignore quota errors
  }
  applyAccentVars(hex, resolveTheme(getThemeMode()), bundle)
  try {
    window.dispatchEvent(new CustomEvent(ACCENT_EVENT, { detail: { color: hex } }))
  } catch (e) {
    // non-browser environment
  }
  return hex
}

export function watchAccentChange(onChange: (color: string) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent).detail as { color?: string } | undefined
    onChange((detail && detail.color) || getAccentColor())
  }
  const storageHandler = (ev: StorageEvent) => {
    if (ev.key === ACCENT_STORAGE_KEY || ev.key === null) onChange(getAccentColor())
  }
  window.addEventListener(ACCENT_EVENT, handler)
  window.addEventListener('storage', storageHandler)
  return () => {
    window.removeEventListener(ACCENT_EVENT, handler)
    window.removeEventListener('storage', storageHandler)
  }
}

export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch (e) {
    return false
  }
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  return systemPrefersDark() ? 'dark' : 'light'
}

export function getThemeMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch (e) {
    // ignore
  }
  return 'system'
}

export function applyThemeMode(mode: ThemeMode): void {
  const resolved = resolveTheme(mode)
  const el = document.documentElement
  el.setAttribute('data-theme', resolved)
  el.setAttribute('data-theme-mode', mode)
  el.style.colorScheme = resolved
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch (e) {
    // ignore storage quota errors
  }
  const color = getAccentColor()
  applyAccentVars(color, resolved)
  try {
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: { mode, resolved } }))
  } catch (e) {
    // ignore non-browser
  }
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  if (mode === 'system') return 'light'
  if (mode === 'light') return 'dark'
  return 'system'
}

export function watchSystemTheme(onChange: (resolved: 'light' | 'dark') => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {}
  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  const handler = (ev: MediaQueryListEvent) => {
    onChange(ev.matches ? 'dark' : 'light')
  }
  const anyMql = mql as MediaQueryList & { addListener?: (cb: (ev: MediaQueryListEvent) => void) => void; removeListener?: (cb: (ev: MediaQueryListEvent) => void) => void }
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler)
    return () => mql.removeEventListener('change', handler)
  }
  if (typeof anyMql.addListener === 'function') {
    anyMql.addListener(handler)
    return () => {
      if (anyMql.removeListener) anyMql.removeListener(handler)
    }
  }
  return () => {}
}

export function watchThemeMode(onChange: (mode: ThemeMode) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent).detail as { mode?: ThemeMode } | undefined
    onChange((detail && detail.mode) || getThemeMode())
  }
  window.addEventListener(THEME_EVENT, handler)
  return () => window.removeEventListener(THEME_EVENT, handler)
}

export function themeLabel(mode: ThemeMode): string {
  if (mode === 'light') return '浅色模式'
  if (mode === 'dark') return '深色模式'
  return '跟随系统'
}
