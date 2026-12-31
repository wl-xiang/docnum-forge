import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './ui'
import { Icon } from './icons'
import { buildCalendarCells, normalizeDateInput, parseISODate, shiftDateISO, shiftMonth, todayISO } from '../lib/date'
import { useFloatingPosition, useSingleFloating } from '../lib/floating'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export interface DateInputProps {
  id?: string
  label?: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  required?: boolean
  error?: string | null
  hint?: string
  disabled?: boolean
  className?: string
  style?: React.CSSProperties
  name?: string
  'data-testid'?: string
  min?: string
  max?: string
}

/** 完全自绘样式的日期输入与日历弹窗，避免原生 <input type="date"> 的浏览器未换肤弹层。 */
export function DateInput({
  id,
  label,
  value,
  onChange,
  placeholder = 'YYYY-MM-DD',
  required,
  error,
  hint,
  disabled,
  className = '',
  style,
  name,
  min,
  max,
  'data-testid': dataTestId,
}: DateInputProps) {
  const autoId = React.useId()
  const inputId = id || autoId
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value || '')
  const [invalid, setInvalid] = useState(false)
  const today = todayISO()
  const initialParts = parseISODate(value) || parseISODate(today)!
  const [view, setView] = useState({ year: initialParts.year, month: initialParts.month })

  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const { menuRef, pos } = useFloatingPosition(open, wrapRef, {
    matchWidth: false,
    minWidth: 288,
    preferred: 'bottom',
    align: 'start',
    gap: 6,
    margin: 8,
    maxMenuHeight: 420,
  })

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus && inputRef.current) inputRef.current.focus()
  }
  useSingleFloating(open, () => setOpen(false))

  useEffect(() => {
    setDraft(value || '')
    setInvalid(false)
  }, [value])

  useEffect(() => {
    if (!open) return
    const p = parseISODate(value) || parseISODate(todayISO())!
    setView({ year: p.year, month: p.month })
    const onMouse = (e: MouseEvent) => {
      const t = e.target as Node
      if (wrapRef.current && wrapRef.current.contains(t)) return
      if (menuRef.current && menuRef.current.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(true)
      }
    }
    document.addEventListener('mousedown', onMouse)
    document.addEventListener('keydown', onKey, false)
    return () => {
      document.removeEventListener('mousedown', onMouse)
      document.removeEventListener('keydown', onKey, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const inRange = (iso: string) => {
    if (min && iso < min) return false
    if (max && iso > max) return false
    return true
  }

  const commitTyped = (raw: string) => {
    const norm = normalizeDateInput(raw)
    if (norm === '') {
      setInvalid(false)
      onChange('')
      return true
    }
    if (norm && inRange(norm)) {
      setDraft(norm)
      setInvalid(false)
      onChange(norm)
      return true
    }
    setInvalid(true)
    return false
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value
    setDraft(raw)
    if (!raw.trim()) {
      setInvalid(false)
      onChange('')
      return
    }
    const norm = normalizeDateInput(raw)
    if (norm && inRange(norm)) {
      setInvalid(false)
      onChange(norm)
    }
  }

  const selectDay = (iso: string) => {
    if (!inRange(iso)) return
    onChange(iso)
    setDraft(iso)
    setInvalid(false)
    close(true)
  }

  const openCalendar = () => {
    if (disabled) return
    setOpen(true)
  }

  const focusDay = (iso: string) => {
    const p = parseISODate(iso)
    if (p && (p.year !== view.year || p.month !== view.month)) {
      setView({ year: p.year, month: p.month })
    }
    window.setTimeout(() => {
      if (!menuRef.current) return
      const el = menuRef.current.querySelector('[data-date="' + iso + '"]') as HTMLButtonElement | null
      if (el) el.focus()
    }, 0)
  }

  const handleDayKey = (e: React.KeyboardEvent<HTMLButtonElement>, iso: string) => {
    let target = ''
    if (e.key === 'ArrowLeft') target = shiftDateISO(iso, -1)
    else if (e.key === 'ArrowRight') target = shiftDateISO(iso, 1)
    else if (e.key === 'ArrowUp') target = shiftDateISO(iso, -7)
    else if (e.key === 'ArrowDown') target = shiftDateISO(iso, 7)
    if (target) {
      e.preventDefault()
      focusDay(target)
    }
  }

  const shownError = error || (invalid ? '日期格式无效或超出范围，请使用 YYYY-MM-DD' : null)
  const cells = buildCalendarCells(view.year, view.month)
  const prevMonth = () => setView((v) => shiftMonth(v.year, v.month, -1))
  const nextMonth = () => setView((v) => shiftMonth(v.year, v.month, 1))

  return (
    <div className={'field date-field' + (className ? ' ' + className : '')} style={style}>
      {label && (
        <label htmlFor={inputId} className="field-label">
          {label}
          {required && <span style={{ color: 'var(--danger)' }}> *</span>}
        </label>
      )}
      <div ref={wrapRef} className="date-input-wrap">
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className={'input date-input' + (shownError ? ' input-error' : '')}
          placeholder={placeholder}
          value={draft}
          disabled={disabled}
          data-testid={dataTestId}
          aria-invalid={shownError ? true : undefined}
          onChange={handleInputChange}
          onBlur={() => {
            if (!open) commitTyped(draft)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (commitTyped(draft)) close(false)
              else e.preventDefault()
            } else if (e.key === 'ArrowDown' && !open) {
              e.preventDefault()
              openCalendar()
            } else if (e.key === 'Escape' && invalid) {
              setDraft(value || '')
              setInvalid(false)
            }
          }}
        />
        <button
          type="button"
          className="date-toggle-btn"
          disabled={disabled}
          aria-label={label ? label + '：打开日期选择' : '打开日期选择'}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid={dataTestId ? dataTestId + '-toggle' : undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) close(true)
            else openCalendar()
          }}
        >
          <Icon name="calendar" size={16} />
        </button>
      </div>
      <div className="field-meta">
        {shownError ? <div className="field-error">{shownError}</div> : hint ? <div className="field-hint">{hint}</div> : null}
      </div>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="date-popover"
            role="dialog"
            aria-label={(label || '日期选择') + '日历'}
            data-floating-open="true"
            data-placement={pos ? pos.placement : 'bottom'}
            data-testid="date-popover"
            style={{
              top: pos ? pos.top : 0,
              left: pos ? pos.left : 0,
              width: pos ? pos.width : undefined,
              maxHeight: pos ? pos.maxHeight : 420,
              visibility: pos ? 'visible' : 'hidden',
            }}
          >
            <div className="date-popover-header">
              <button type="button" className="date-nav-btn" aria-label="上一月" data-testid="date-prev-month" onClick={prevMonth}>
                <Icon name="chevronLeft" size={16} />
              </button>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--fg)' }}>
                {view.year} 年 {view.month} 月
              </div>
              <button type="button" className="date-nav-btn" aria-label="下一月" data-testid="date-next-month" onClick={nextMonth}>
                <Icon name="chevronRight" size={16} />
              </button>
            </div>
            <div className="calendar-weekdays" aria-hidden="true">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="calendar-grid" role="group" aria-label="日期">
              {cells.map((cell, idx) =>
                cell ? (
                  <button
                    key={cell.iso}
                    type="button"
                    className="date-day"
                    data-date={cell.iso}
                    data-today={cell.iso === today ? 'true' : 'false'}
                    aria-pressed={cell.iso === value}
                    aria-label={cell.iso}
                    disabled={!inRange(cell.iso)}
                    tabIndex={cell.iso === value || (!value && cell.iso === today) ? 0 : -1}
                    onKeyDown={(e) => handleDayKey(e, cell.iso)}
                    onClick={() => selectDay(cell.iso)}
                  >
                    {cell.day}
                  </button>
                ) : (
                  <span key={'blank-' + idx} style={{ display: 'block', height: 32 }} aria-hidden="true" />
                )
              )}
            </div>
            <div className="date-popover-footer">
              <Button
                size="sm"
                variant="ghost"
                data-testid="date-clear-btn"
                onClick={() => {
                  onChange('')
                  setDraft('')
                  setInvalid(false)
                  close(true)
                }}
              >
                清除
              </Button>
              <Button size="sm" variant="secondary" data-testid="date-today-btn" disabled={!inRange(today)} onClick={() => selectDay(today)}>
                今天
              </Button>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
