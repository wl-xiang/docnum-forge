export type ThemeMode = 'system' | 'light' | 'dark'

const THEME_KEY = 'docnum.theme'

function systemPrefersDark(): boolean {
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
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  if (mode === 'system') return 'light'
  if (mode === 'light') return 'dark'
  return 'system'
}

export function watchSystemTheme(onChange: (resolved: 'light' | 'dark') => void): () => void {
  if (!window.matchMedia) return () => {}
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

export function themeLabel(mode: ThemeMode): string {
  if (mode === 'light') return '浅色模式'
  if (mode === 'dark') return '深色模式'
  return '跟随系统'
}
