import React, { useEffect, useRef, useState } from 'react'
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  applyThemeMode,
  contrastRatio,
  getAccentColor,
  getAccentPalette,
  getThemeMode,
  hexToHsv,
  hsvToHex,
  normalizeHexColor,
  resolveTheme,
  setAccentColor,
  watchAccentChange,
  watchThemeMode,
  type ThemeMode,
} from '../lib/theme'
import { Icon } from './icons'
import { Tooltip } from './Tooltip'

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

/** 外观模式与主题色配置：预设色一键切换 + 自绘 SV/色相/HEX 调色器（不使用原生 type=color 系统弹窗）。 */
export function AccentSettings({ compact = false, wide = false }: { compact?: boolean; wide?: boolean }) {
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode())
  const [accent, setAccent] = useState(() => getAccentColor())
  const [hsv, setHsv] = useState(() => hexToHsv(getAccentColor()))
  const [hexDraft, setHexDraft] = useState(() => getAccentColor())
  const [hexErr, setHexErr] = useState<string | null>(null)
  const [customOpen, setCustomOpen] = useState(() => {
    const c = getAccentColor()
    return !ACCENT_PRESETS.some((p) => p.color === c)
  })
  const ownUpdateRef = useRef<string | null>(null)
  const svRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  useEffect(() => {
    const unwatchMode = watchThemeMode((m) => setMode(m))
    const unwatchAccent = watchAccentChange((c) => {
      if (ownUpdateRef.current && ownUpdateRef.current === c) {
        ownUpdateRef.current = null
        return
      }
      setAccent(c)
      setHexDraft(c)
      setHsv(hexToHsv(c))
      setHexErr(null)
    })
    return () => {
      unwatchMode()
      unwatchAccent()
    }
  }, [])

  const chooseAccent = (hex: string) => {
    const normalized = normalizeHexColor(hex)
    if (!normalized) return
    ownUpdateRef.current = normalized
    setAccentColor(normalized)
    setAccent(normalized)
    setHexDraft(normalized)
    setHsv(hexToHsv(normalized))
    setHexErr(null)
  }

  const changeMode = (m: ThemeMode) => {
    applyThemeMode(m)
    setMode(m)
  }

  const updateHsv = (next: { h: number; s: number; v: number }) => {
    setHsv(next)
    chooseAccent(hsvToHex(next.h, next.s, next.v))
  }

  const pickFromSvEvent = (clientX: number, clientY: number) => {
    const el = svRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return
    const s = clamp(((clientX - r.left) / r.width) * 100, 0, 100)
    const v = clamp((1 - (clientY - r.top) / r.height) * 100, 0, 100)
    updateHsv({ h: hsv.h, s, v })
  }

  const handleHexText = (text: string) => {
    setHexDraft(text)
    if (!text.trim()) {
      setHexErr('请输入 HEX 颜色，如 #2563eb')
      return
    }
    const norm = normalizeHexColor(text)
    if (norm) {
      setHexErr(null)
      chooseAccent(norm)
    } else {
      setHexErr('需为 3 位或 6 位十六进制，例如 #2563eb')
    }
  }

  const resolved = resolveTheme(mode)
  const pal = getAccentPalette(accent, resolved)
  const btnRatio = contrastRatio(pal['--primary-btn-bg'], pal['--primary-btn-fg'])
  const hsvBg = 'hsl(' + Math.round(hsv.h) + ', 100%, 50%)'
  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: 'var(--fg-muted)', lineHeight: '20px', height: 20 }

  return (
    <div
      className={
        compact
          ? 'accent-settings accent-settings-compact'
          : wide
            ? 'accent-settings accent-settings-wide'
            : 'accent-settings'
      }
      data-accent-color={accent}
    >
      <div className="accent-block-mode">
        <div style={{ ...labelStyle, marginBottom: 'var(--s-2)' }}>外观模式</div>
        <div className="accent-choice-grid" role="group" aria-label="外观模式">
          {(
            [
              { m: 'system' as ThemeMode, label: '跟随系统', icon: 'monitor' as const },
              { m: 'light' as ThemeMode, label: '浅色', icon: 'sun' as const },
              { m: 'dark' as ThemeMode, label: '深色', icon: 'moon' as const },
            ]
          ).map((it) => (
            <button
              key={it.m}
              type="button"
              className="accent-choice-btn"
              data-accent-mode={it.m}
              aria-pressed={mode === it.m}
              onClick={() => changeMode(it.m)}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--s-1)', height: 36 }}
            >
              <Icon name={it.icon} size={16} />
              <span>{it.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div
        className="accent-block-color"
        style={{ marginTop: compact ? 'var(--s-3)' : wide ? 0 : 'var(--s-4)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--s-2)' }}>
          <span style={labelStyle}>主题色</span>
          <button
            type="button"
            onClick={() => chooseAccent(DEFAULT_ACCENT)}
            data-testid="accent-reset"
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--primary)',
              fontSize: 12,
              lineHeight: '20px',
              height: 20,
              padding: 0,
              cursor: 'pointer',
            }}
          >
            恢复默认
          </button>
        </div>
        <div className="accent-preset-grid" role="group" aria-label="主题色预设">
          {ACCENT_PRESETS.map((p) => {
            const active = accent === p.color
            return (
              <Tooltip key={p.id} label={p.name + ' ' + p.color} placement="bottom" delay={260}>
                <button
                  type="button"
                  className="accent-preset-btn"
                  data-accent-preset={p.id}
                  aria-pressed={active}
                  onClick={() => chooseAccent(p.color)}
                >
                  <span className="accent-dot" style={{ background: p.color }} />
                  <span className="accent-preset-name">{p.name}</span>
                  <span className="accent-preset-check" aria-hidden="true">
                    {active ? <Icon name="check" size={16} /> : null}
                  </span>
                </button>
              </Tooltip>
            )
          })}
        </div>
      </div>

      <div
        style={{ marginTop: compact ? 'var(--s-3)' : wide ? 0 : 'var(--s-4)' }}
        className="custom-color-row accent-block-custom"
      >
        <input
          type="text"
          value={hexDraft}
          onChange={(e) => handleHexText(e.target.value)}
          aria-label="自定义主题色 HEX"
          placeholder="#2563eb"
          maxLength={7}
          data-testid="accent-hex-input"
          className={'input accent-hex-input' + (hexErr ? ' input-error' : '')}
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13 }}
        />
        <button
          type="button"
          className="color-trigger-btn"
          onClick={() => setCustomOpen((v) => !v)}
          aria-expanded={customOpen}
          data-testid="accent-custom-toggle"
        >
          <Icon name="palette" size={16} />
          <span>{customOpen ? '收起调色' : '调色盘'}</span>
        </button>
      </div>
      {hexErr && <div className="field-error accent-block-error">{hexErr}</div>}

      {customOpen && (
        <div
          style={{ marginTop: compact ? 'var(--s-3)' : wide ? 0 : 'var(--s-4)' }}
          className="accent-block-panel"
          data-testid="accent-custom-panel"
        >
          <div
            ref={svRef}
            className="sv-pad"
            style={{ backgroundColor: hsvBg }}
            role="slider"
            aria-label="饱和度与明度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(hsv.s)}
            tabIndex={0}
            onPointerDown={(e) => {
              draggingRef.current = true
              try {
                e.currentTarget.setPointerCapture(e.pointerId)
              } catch (err) {
                // fallback without capture
              }
              pickFromSvEvent(e.clientX, e.clientY)
            }}
            onPointerMove={(e) => {
              if (draggingRef.current) pickFromSvEvent(e.clientX, e.clientY)
            }}
            onPointerUp={(e) => {
              draggingRef.current = false
              try {
                e.currentTarget.releasePointerCapture(e.pointerId)
              } catch (err) {
                // ignore
              }
            }}
            onPointerCancel={() => {
              draggingRef.current = false
            }}
            onKeyDown={(e) => {
              const delta = e.shiftKey ? 10 : 3
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                updateHsv({ ...hsv, s: clamp(hsv.s - delta, 0, 100) })
              } else if (e.key === 'ArrowRight') {
                e.preventDefault()
                updateHsv({ ...hsv, s: clamp(hsv.s + delta, 0, 100) })
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                updateHsv({ ...hsv, v: clamp(hsv.v + delta, 0, 100) })
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                updateHsv({ ...hsv, v: clamp(hsv.v - delta, 0, 100) })
              }
            }}
          >
            <span className="sv-handle" style={{ left: hsv.s + '%', top: 100 - hsv.v + '%' }} />
          </div>
          <input
            type="range"
            min={0}
            max={359}
            value={Math.round(hsv.h)}
            className="hue-range"
            aria-label="色相"
            data-testid="accent-hue-range"
            onChange={(e) => updateHsv({ ...hsv, h: Number(e.target.value) })}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'var(--s-2)', fontSize: 11, color: 'var(--fg-muted)', lineHeight: 1.4 }}>
            <span>对比度自适应（{resolved === 'light' ? '浅色' : '深色'}）</span>
            <span className="text-mono-num" style={{ color: 'var(--fg)' }}>按钮 {btnRatio.toFixed(1)}:1</span>
          </div>
        </div>
      )}
    </div>
  )
}
