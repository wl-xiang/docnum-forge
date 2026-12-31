import React, { useRef, useState } from 'react'
import { Icon } from './icons'
import { SettingsPopover } from './SettingsPopover'

/**
 * 外观入口（统一入口）：
 * 全站不再单独放置深色/浅色模式开关，明暗模式与主题色统一收敛到「设置」浮层内。
 * 未登录页（登录 / 首次初始化）没有个人设置路由，此时隐藏「进入个人设置与账号安全」。
 */
export function AppearanceEntry({ onOpenSettingsPage }: { onOpenSettingsPage?: () => void }) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-ghost topbar-control-btn"
        data-testid="settings-entry"
        aria-label="设置：外观与主题色"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          color: open ? 'var(--primary)' : 'var(--fg)',
          background: open ? 'var(--primary-soft)' : undefined,
        }}
      >
        <Icon name="settings" size={16} />
        <span className="topbar-control-label" style={{ fontSize: 12 }}>设置</span>
      </button>
      <SettingsPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={btnRef as React.RefObject<HTMLElement>}
        onOpenSettingsPage={onOpenSettingsPage}
      />
    </>
  )
}
