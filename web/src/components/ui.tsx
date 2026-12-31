import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'
import type { BadgeKind } from '../lib/format'
import { STATUS_META, statusLabel } from '../lib/format'
import { useFloatingPosition, useSingleFloating } from '../lib/floating'

/* ---------------------------------- Button ---------------------------------- */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-outline'
  size?: 'md' | 'sm'
  loading?: boolean
  icon?: React.ReactNode
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  className = '',
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const cls = 'btn btn-' + variant + (size === 'sm' ? ' btn-sm' : '') + (className ? ' ' + className : '')
  return (
    <button type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? (
        <span
          className="inline-block"
          style={{ width: 12, height: 12, borderRadius: 9999, border: '2px solid currentColor', borderTopColor: 'transparent', animation: 'spin 0.8s linear infinite' }}
        />
      ) : (
        icon
      )}
      {children}
    </button>
  )
}

/* ------------------------------- Text Inputs -------------------------------- */

export interface TextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string
  error?: string | null
  hint?: string
  required?: boolean
  prefixIcon?: React.ReactNode
}

export const TextInput = React.forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { label, error, hint, required, prefixIcon, className = '', id, ...rest },
  ref
) {
  const autoId = React.useId()
  const inputId = id || autoId
  const inputEl = (
    <input
      id={inputId}
      ref={ref}
      className={'input' + (error ? ' input-error' : '') + (prefixIcon ? ' input-has-prefix' : '')}
      aria-invalid={error ? true : undefined}
      {...rest}
    />
  )
  return (
    <div className={'field' + (className ? ' ' + className : '')}>
      {label && (
        <label htmlFor={inputId} className="field-label">
          {label}
          {required && <span style={{ color: 'var(--danger)' }}> *</span>}
        </label>
      )}
      {prefixIcon ? (
        <div className="input-wrap">
          <span className="input-prefix-icon">{prefixIcon}</span>
          {inputEl}
        </div>
      ) : (
        inputEl
      )}
      <div className="field-meta">
        {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
      </div>
    </div>
  )
})

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string
  error?: string | null
  hint?: string
  required?: boolean
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, error, hint, required, className = '', id, ...rest },
  ref
) {
  const inputId = id || React.useId()
  return (
    <div className={'field' + (className ? ' ' + className : '')}>
      {label && (
        <label htmlFor={inputId} className="field-label">
          {label}
          {required && <span style={{ color: 'var(--danger)' }}> *</span>}
        </label>
      )}
      <textarea id={inputId} ref={ref} className={'textarea' + (error ? ' input-error' : '')} aria-invalid={error ? true : undefined} {...rest} />
      <div className="field-meta">
        {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
      </div>
    </div>
  )
})

/* --------------------------------- Checkbox --------------------------------- */

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: React.ReactNode
  disabled?: boolean
  indeterminate?: boolean
}

export function Checkbox({ checked, onChange, label, disabled, indeterminate }: CheckboxProps) {
  const showMark = checked || !!indeterminate
  return (
    <label className="ui-checkbox" data-checked={showMark ? 'true' : 'false'} data-disabled={disabled ? 'true' : 'false'}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        style={{ position: 'absolute', opacity: 0, width: 16, height: 16, margin: 0, pointerEvents: 'none' }}
      />
      <span className="ui-checkbox-box">
        {indeterminate && !checked ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" strokeWidth={2.5} strokeLinecap="round">
            <path d="M5 12h14" />
          </svg>
        ) : checked ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>
        ) : null}
      </span>
      {label ? <span>{label}</span> : null}
    </label>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: React.ReactNode
  disabled?: boolean
}) {
  return (
    <label className="ui-checkbox" data-disabled={disabled ? 'true' : 'false'} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--s-2)' }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ position: 'absolute', opacity: 0, width: 36, height: 20, margin: 0 }} />
      <span
        style={{
          width: 36,
          height: 20,
          borderRadius: 9999,
          background: checked ? 'var(--primary-btn-bg)' : 'var(--scrollbar-thumb)',
          position: 'relative',
          display: 'inline-block',
          transition: 'background-color 0.16s ease',
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: checked ? 18 : 2,
            width: 16,
            height: 16,
            borderRadius: 9999,
            background: checked ? 'var(--switch-thumb-on)' : '#ffffff',
            transition: 'left 0.2s cubic-bezier(0.22, 1.3, 0.36, 1), background-color 0.16s ease',
            boxShadow: '0 0 0 2px var(--surface), 0 1px 3px rgba(0,0,0,0.22)',
          }}
        />
      </span>
      {label ? <span>{label}</span> : null}
    </label>
  )
}

/* ---------------------------------- Select ---------------------------------- */

export interface SelectOption {
  value: string
  label: string
  hint?: string
  disabled?: boolean
}

export function Select({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled,
  label,
  required,
  error,
  hint,
  id,
  style,
  className = '',
  prefix,
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  label?: string
  required?: boolean
  error?: string | null
  hint?: string
  id?: string
  style?: React.CSSProperties
  className?: string
  prefix?: React.ReactNode
  'aria-label'?: string
  'data-testid'?: string
}) {
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const autoId = React.useId()
  const triggerId = id || 'select-' + autoId
  const listboxId = triggerId + '-listbox'

  const selected = options.filter((o) => o.value === value)[0]
  const { menuRef, pos } = useFloatingPosition(open, btnRef, {
    matchWidth: true,
    gap: 6,
    margin: 8,
    preferred: 'bottom',
    maxMenuHeight: 264,
  })

  const firstEnabledIdx = () => {
    const idx = options.findIndex((o) => !o.disabled)
    return idx >= 0 ? idx : 0
  }
  const initialActiveIdx = () => {
    const sel = options.findIndex((o) => o.value === value && !o.disabled)
    return sel >= 0 ? sel : firstEnabledIdx()
  }

  const openMenu = () => {
    if (disabled) return
    setActiveIdx(initialActiveIdx())
    setOpen(true)
  }

  const closeMenu = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus && btnRef.current) btnRef.current.focus()
  }
  useSingleFloating(open, () => setOpen(false))

  useEffect(() => {
    if (!open) return
    const onDocMouse = (e: MouseEvent) => {
      const t = e.target as Node
      if (wrapRef.current && wrapRef.current.contains(t)) return
      if (menuRef.current && menuRef.current.contains(t)) return
      setOpen(false)
    }
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
      }
    }
    document.addEventListener('mousedown', onDocMouse)
    document.addEventListener('keydown', onDocKey, false)
    return () => {
      document.removeEventListener('mousedown', onDocMouse)
      document.removeEventListener('keydown', onDocKey, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open || !menuRef.current) return
    const menu = menuRef.current
    const item = document.getElementById(listboxId + '-opt-' + activeIdx)
    if (!item) return
    const itemTop = item.offsetTop
    const itemBottom = itemTop + item.offsetHeight
    if (itemTop < menu.scrollTop) menu.scrollTop = Math.max(0, itemTop - 4)
    else if (itemBottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = itemBottom - menu.clientHeight + 4
  }, [open, activeIdx, pos, listboxId, menuRef])

  const chooseOption = (opt: SelectOption | undefined) => {
    if (!opt || opt.disabled) return
    onChange(opt.value)
    closeMenu(true)
  }

  const handleKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        openMenu()
        return
      }
      const dir = e.key === 'ArrowDown' ? 1 : -1
      let next = activeIdx
      for (let step = 0; step < options.length; step++) {
        next = (next + dir + options.length) % options.length
        if (!options[next].disabled) break
      }
      setActiveIdx(next)
    } else if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault()
      chooseOption(options[activeIdx])
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openMenu()
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
    }
  }

  const hasFieldChrome = !!(label || error || hint)
  const trigger = (
    <div className="select-control">
      <button
        id={triggerId}
        ref={btnRef}
        type="button"
        className="select-trigger"
        style={error ? { borderColor: 'var(--danger)' } : undefined}
        disabled={disabled}
        data-testid={dataTestId}
        aria-label={ariaLabel || (label && !selected ? label : undefined)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && options[activeIdx] ? listboxId + '-opt-' + activeIdx : undefined}
        onClick={() => {
          if (open) closeMenu(false)
          else openMenu()
        }}
        onKeyDown={handleKey}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', minWidth: 0, flex: 1 }}>
          {prefix ? <span className="select-trigger-prefix">{prefix}</span> : null}
          <span className="select-trigger-value" style={{ color: selected ? 'var(--fg)' : 'var(--fg-muted)' }}>
            {selected ? selected.label : placeholder}
          </span>
        </span>
        <span className="select-chevron">
          <Icon name="chevronDown" size={16} />
        </span>
      </button>
    </div>
  )

  return (
    <div ref={wrapRef} className={(hasFieldChrome ? 'field ' : '') + 'select-field-root' + (className ? ' ' + className : '')} style={style}>
      {label && (
        <label htmlFor={triggerId} className="field-label">
          {label}
          {required && <span style={{ color: 'var(--danger)' }}> *</span>}
        </label>
      )}
      {trigger}
      <div className="field-meta">
        {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
      </div>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            className="select-menu"
            role="listbox"
            aria-label={label || ariaLabel || placeholder}
            data-placement={pos ? pos.placement : 'bottom'}
            data-floating-open="true"
            style={{
              top: pos ? pos.top : 0,
              left: pos ? pos.left : 0,
              width: pos ? pos.width : undefined,
              maxHeight: pos ? pos.maxHeight : 264,
              visibility: pos ? 'visible' : 'hidden',
            }}
          >
            {options.length === 0 && <div style={{ padding: 'var(--s-3)', fontSize: 12, color: 'var(--fg-muted)' }}>暂无可选项</div>}
            {options.map((o, idx) => (
              <button
                key={o.value}
                id={listboxId + '-opt-' + idx}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={o.value === value}
                data-active={o.value === value || idx === activeIdx ? 'true' : 'false'}
                disabled={o.disabled}
                className="select-option"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => chooseOption(o)}
              >
                <span className="select-option-label">
                  {o.label}
                  {o.hint ? <span style={{ marginLeft: 'var(--s-2)', fontSize: 12, color: 'var(--fg-muted)' }}>{o.hint}</span> : null}
                </span>
                {o.value === value && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}

/* ---------------------------------- Badges ---------------------------------- */

export function Badge({ kind = 'neutral', children, title }: { kind?: BadgeKind; children: React.ReactNode; title?: string }) {
  return (
    <span className={'badge badge-' + kind} title={title}>
      {children}
    </span>
  )
}

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status]
  return <Badge kind={meta ? meta.badge : 'neutral'}>{statusLabel(status)}</Badge>
}

/* ---------------------------------- Alert ----------------------------------- */

export function Alert({
  tone = 'info',
  title,
  children,
  className = '',
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success'
  title?: React.ReactNode
  children?: React.ReactNode
  className?: string
}) {
  const colors = {
    info: { bg: 'var(--badge-primary-bg)', fg: 'var(--badge-primary-fg)', icon: 'info' as const },
    warning: { bg: 'var(--badge-warning-bg)', fg: 'var(--badge-warning-fg)', icon: 'alert' as const },
    danger: { bg: 'var(--badge-danger-bg)', fg: 'var(--badge-danger-fg)', icon: 'alert' as const },
    success: { bg: 'var(--badge-success-bg)', fg: 'var(--badge-success-fg)', icon: 'check' as const },
  }
  const c = colors[tone]
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={'alert-banner' + (className ? ' ' + className : '')}
      style={{
        display: 'flex',
        gap: 'var(--s-3)',
        alignItems: 'flex-start',
        padding: 'var(--s-3) var(--s-4)',
        borderRadius: 'var(--inner-surface-r, var(--r-lg))',
        background: c.bg,
        color: c.fg,
        fontSize: 13,
        lineHeight: 1.5,
      }}
    >
      <div style={{ paddingTop: 1, flexShrink: 0, display: 'flex' }}>
        <Icon name={c.icon} size={16} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        {title && <div style={{ fontWeight: 600, marginBottom: children ? 4 : 0 }}>{title}</div>}
        {children && <div>{children}</div>}
      </div>
    </div>
  )
}

/* ---------------------------------- Modal ----------------------------------- */

const openModalStack: number[] = []

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 560,
  closeOnBackdrop = true,
  preventClose = false,
}: {
  open: boolean
  title: React.ReactNode
  onClose: () => void
  children?: React.ReactNode
  footer?: React.ReactNode
  width?: number
  closeOnBackdrop?: boolean
  preventClose?: boolean
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const modalIdRef = useRef(Math.floor(Math.random() * 1e9))

  useEffect(() => {
    if (!open) return
    const modalId = modalIdRef.current
    openModalStack.push(modalId)
    const prevOverflow = document.body.style.overflow
    const previouslyFocused = document.activeElement as HTMLElement | null
    document.body.style.overflow = 'hidden'

    const focusTimer = window.setTimeout(() => {
      if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
        panelRef.current.focus()
      }
    }, 0)

    const onKey = (e: KeyboardEvent) => {
      // 只让最顶层弹窗处理；有打开的 Portal 下拉/日期浮层时把 Escape 优先交给浮层。
      if (openModalStack[openModalStack.length - 1] !== modalId) return
      if (e.key === 'Escape' && !preventClose) {
        if (e.defaultPrevented || document.querySelector('[data-floating-open="true"]')) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key === 'Tab' && !document.querySelector('[data-floating-open="true"]') && panelRef.current) {
        const nodes = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
        const list: HTMLElement[] = []
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i].getClientRects().length > 0) list.push(nodes[i])
        }
        if (!list.length) {
          e.preventDefault()
          return
        }
        const first = list[0]
        const last = list[list.length - 1]
        const active = document.activeElement as HTMLElement | null
        if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(focusTimer)
      const idx = openModalStack.indexOf(modalId)
      if (idx >= 0) openModalStack.splice(idx, 1)
      document.body.style.overflow = prevOverflow
      document.removeEventListener('keydown', onKey, true)
      if (previouslyFocused && document.contains(previouslyFocused)) {
        try {
          previouslyFocused.focus()
        } catch (e) {
          // ignore focus restore failures
        }
      }
    }
  }, [open, onClose, preventClose])

  if (!open) return null
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (closeOnBackdrop && !preventClose && e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={panelRef} tabIndex={-1} className="modal-panel" role="dialog" aria-modal="true" style={{ maxWidth: width, outline: 'none' }}>
        <div className="modal-header">
          <div style={{ fontSize: 16, fontWeight: 600, lineHeight: 1.3, minWidth: 0 }}>{title}</div>
          <Button variant="ghost" size="sm" className="btn-icon-only" aria-label="关闭弹窗" onClick={onClose} disabled={preventClose}>
            <Icon name="x" size={16} />
          </Button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean
  title: string
  message?: React.ReactNode
  confirmText?: string
  cancelText?: string
  danger?: boolean
  loading?: boolean
  onConfirm: () => void
  onCancel: () => void
  children?: React.ReactNode
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      preventClose={loading}
      width={480}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={loading}>
            {cancelText}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading} data-testid="confirm-submit">
            {confirmText}
          </Button>
        </>
      }
    >
      {message && <div style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--fg)', whiteSpace: 'pre-wrap' }}>{message}</div>}
      {children && <div style={{ marginTop: message ? 'var(--s-4)' : 0 }}>{children}</div>}
    </Modal>
  )
}

/* ---------------------------------- Toast ----------------------------------- */

interface ToastItem {
  id: number
  kind: 'success' | 'error' | 'info' | 'warning'
  message: string
  detail?: string
}

interface ToastContextValue {
  toast: (kind: ToastItem['kind'], message: string, detail?: string) => void
  success: (message: string) => void
  error: (errOrMsg: unknown, detail?: string) => void
}

const ToastContext = React.createContext<ToastContextValue | null>(null)

export function useToast(): ToastContextValue {
  const ctx = React.useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within ToastProvider')
  return ctx
}

let toastSeq = 1

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const remove = (id: number) => setItems((prev) => prev.filter((t) => t.id !== id))

  const push = (kind: ToastItem['kind'], message: string, detail?: string) => {
    const id = toastSeq++
    setItems((prev) => [...prev.slice(-4), { id, kind, message, detail }])
    const ttl = kind === 'success' ? 2500 : kind === 'error' ? 8000 : 3500
    setTimeout(() => remove(id), ttl)
  }

  const value: ToastContextValue = {
    toast: push,
    success: (message) => push('success', message),
    error: (errOrMsg, detail) => {
      let msg = ''
      let d = detail
      if (errOrMsg instanceof Error) {
        msg = errOrMsg.message
        if (!d && 'status' in (errOrMsg as unknown as Record<string, unknown>)) {
          const e = errOrMsg as unknown as { status: number; traceId?: string }
          d = 'HTTP 状态：' + e.status + (e.traceId ? '\nTrace ID：' + e.traceId : '')
        }
      } else {
        msg = String(errOrMsg || '网络异常，请稍后重试')
      }
      push('error', msg, d)
    },
  }

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="toast-stack" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className="toast-item" data-toast-kind={t.kind} style={{ borderLeftWidth: 4, borderLeftColor: t.kind === 'success' ? 'var(--success)' : t.kind === 'error' ? 'var(--danger)' : t.kind === 'warning' ? 'var(--warning)' : 'var(--primary)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
                  <Icon name={t.kind === 'success' ? 'check' : t.kind === 'error' ? 'alert' : 'info'} size={16} />
                  <span style={{ wordBreak: 'break-word' }}>{t.message}</span>
                </div>
                {t.kind === 'error' && t.detail && (
                  <details style={{ marginTop: 'var(--s-1)', fontSize: 12, color: 'var(--fg-muted)' }}>
                    <summary style={{ cursor: 'pointer' }}>展开详情</summary>
                    <pre style={{ margin: 'var(--s-1) 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{t.detail}</pre>
                  </details>
                )}
              </div>
              <button type="button" onClick={() => remove(t.id)} aria-label="关闭通知" style={{ border: 'none', background: 'transparent', color: 'var(--fg-muted)', cursor: 'pointer', padding: 0, flexShrink: 0 }}>
                <Icon name="x" size={16} />
              </button>
            </div>
          ))}
        </div>,
        document.body
      )}
    </ToastContext.Provider>
  )
}

/* -------------------------------- Skeletons --------------------------------- */

export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c}>
              <div className="skeleton" style={{ height: 14, width: c === 0 ? 72 : c === cols - 1 ? 80 : '72%' }} />
            </td>
          ))}
        </tr>
      ))}
    </>
  )
}

export function SkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 'var(--s-4)' }}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card card-padded">
          <div className="skeleton" style={{ height: 18, width: '50%', marginBottom: 'var(--s-4)' }} />
          <div className="skeleton" style={{ height: 28, width: '75%', marginBottom: 'var(--s-3)' }} />
          <div className="skeleton" style={{ height: 14, width: '90%' }} />
        </div>
      ))}
    </div>
  )
}

/* -------------------------------- EmptyState -------------------------------- */

export function EmptyState({
  title = '暂无数据',
  description,
  action,
  compact = false,
}: {
  title?: string
  description?: string
  action?: React.ReactNode
  compact?: boolean
}) {
  return (
    <div style={{ textAlign: 'center', padding: compact ? 'var(--s-6)' : 'var(--s-10) var(--s-6)' }}>
      <svg width="64" height="64" viewBox="0 0 64 64" fill="none" style={{ marginBottom: 'var(--s-3)' }} aria-hidden="true">
        <rect x="10" y="16" width="44" height="36" rx="8" fill="var(--primary-soft)" stroke="var(--line-strong)" strokeWidth="1.5" />
        <path d="M18 26h28M18 34h18M18 42h22" stroke="var(--primary)" strokeWidth="1.75" strokeLinecap="round" />
        <circle cx="48" cy="18" r="10" fill="var(--badge-primary-bg)" />
        <path d="M44 18h8M48 14v8" stroke="var(--primary)" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--fg)', marginBottom: 'var(--s-1)' }}>{title}</div>
      {description && <div style={{ fontSize: 13, color: 'var(--fg-muted)', marginBottom: action ? 'var(--s-4)' : 0 }}>{description}</div>}
      {action && <div style={{ marginTop: 'var(--s-4)' }}>{action}</div>}
    </div>
  )
}

/* -------------------------------- Pagination -------------------------------- */

export function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number
  pageSize: number
  total: number
  onChange: (page: number) => void
}) {
  const pages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  const nums: number[] = []
  let start = Math.max(1, page - 2)
  const end = Math.min(pages, start + 4)
  start = Math.max(1, end - 4)
  for (let p = start; p <= end; p++) nums.push(p)
  return (
    <div className="pagination">
      <span>共 {total} 条 · 第 {page}/{pages} 页</span>
      <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        <Icon name="chevronLeft" size={16} /> 上一页
      </Button>
      {nums.map((p) => (
        <Button key={p} size="sm" variant={p === page ? 'primary' : 'secondary'} onClick={() => onChange(p)}>
          {p}
        </Button>
      ))}
      <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onChange(page + 1)}>
        下一页 <Icon name="chevronRight" size={16} />
      </Button>
    </div>
  )
}

/* ----------------------------------- Tabs ----------------------------------- */

export function Tabs({
  items,
  active,
  onChange,
}: {
  items: Array<{ key: string; label: string; count?: number }>
  active: string
  onChange: (key: string) => void
}) {
  return (
    <div className="tabs" role="tablist">
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          role="tab"
          aria-selected={it.key === active}
          className="tab-item"
          data-active={it.key === active ? 'true' : 'false'}
          onClick={() => onChange(it.key)}
        >
          {it.label}
          {typeof it.count === 'number' ? ' (' + it.count + ')' : ''}
        </button>
      ))}
    </div>
  )
}

/* ------------------------------- ProgressBar -------------------------------- */

export function ProgressBar({ value, indeterminate = false }: { value?: number; indeterminate?: boolean }) {
  const pct = typeof value === 'number' ? Math.max(0, Math.min(100, value)) : 35
  return (
    <div className="progress-track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div
        className="progress-bar"
        style={{
          width: pct + '%',
          animation: indeterminate ? 'skeletonPulse 1.1s ease-in-out infinite' : undefined,
          transition: indeterminate ? 'none' : undefined,
        }}
      />
    </div>
  )
}

/* -------------------------------- Forbidden --------------------------------- */

export function ForbiddenPanel({ title = '当前角色无权访问此页面', description }: { title?: string; description?: string }) {
  return (
    <div className="card card-padded" style={{ maxWidth: 680, margin: 'var(--s-4) 0 0 0' }}>
      <EmptyState
        title={title}
        description={description || '如需访问，请联系超级管理员调整角色或加入对应工作区。'}
        action={
          <Button variant="secondary" onClick={() => window.history.back()}>
            返回上一页
          </Button>
        }
      />
    </div>
  )
}
