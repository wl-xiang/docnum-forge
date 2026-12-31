import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { AccentSettings } from './AccentSettings'
import { Button } from './ui'
import { Icon } from './icons'
import { useFloatingPosition, useSingleFloating } from '../lib/floating'

export function SettingsPopover({
  open,
  onClose,
  anchorRef,
  onOpenSettingsPage,
}: {
  open: boolean
  onClose: () => void
  anchorRef: React.RefObject<HTMLElement>
  onOpenSettingsPage?: () => void
}) {
  const { menuRef, pos } = useFloatingPosition(open, anchorRef, {
    matchWidth: false,
    minWidth: 336,
    align: 'end',
    preferred: 'bottom',
    gap: 8,
    margin: 12,
    maxMenuHeight: 640,
  })
  useSingleFloating(open, onClose)

  useEffect(() => {
    if (!open) return
    const onMouse = (e: MouseEvent) => {
      const t = e.target as Node
      if (menuRef.current && menuRef.current.contains(t)) return
      if (anchorRef.current && anchorRef.current.contains(t)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        if (anchorRef.current) (anchorRef.current as HTMLElement).focus()
      }
    }
    document.addEventListener('mousedown', onMouse)
    document.addEventListener('keydown', onKey, false)
    return () => {
      document.removeEventListener('mousedown', onMouse)
      document.removeEventListener('keydown', onKey, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div
      ref={menuRef}
      className="settings-popover"
      role="dialog"
      aria-label="外观与主题色设置"
      data-floating-open="true"
      data-testid="settings-popover"
      data-placement={pos ? pos.placement : 'bottom'}
      style={{
        top: pos ? pos.top : 0,
        left: pos ? pos.left : 0,
        maxHeight: pos ? pos.maxHeight : 640,
        visibility: pos ? 'visible' : 'hidden',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--s-3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', fontSize: 14, fontWeight: 600, color: 'var(--fg)' }}>
          <Icon name="palette" size={16} />
          <span>外观与主题色</span>
        </div>
        <Button variant="ghost" size="sm" className="btn-icon-only" aria-label="关闭设置浮层" onClick={onClose} style={{ height: 28, width: 28 }}>
          <Icon name="x" size={16} />
        </Button>
      </div>
      <AccentSettings compact />
      {onOpenSettingsPage && (
        <div style={{ marginTop: 'var(--s-3)', paddingTop: 'var(--s-3)', borderTop: '1px solid var(--line)' }}>
          <Button
            variant="secondary"
            size="sm"
            style={{ width: '100%', borderRadius: 'var(--r-popover-inner)' }}
            data-testid="open-full-settings"
            onClick={() => {
              onClose()
              onOpenSettingsPage()
            }}
          >
            进入个人设置与账号安全
            <Icon name="chevronRight" size={16} />
          </Button>
        </div>
      )}
    </div>,
    document.body
  )
}
