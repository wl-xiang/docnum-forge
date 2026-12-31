import React, { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { Icon } from './icons'
import type { IconName } from './icons'
import { Badge, ForbiddenPanel, Select, SkeletonCards } from './ui'
import { Tooltip } from './Tooltip'
import { SettingsPopover } from './SettingsPopover'
import { getThemeMode, nextThemeMode, applyThemeMode, themeLabel, watchSystemTheme, watchThemeMode, type ThemeMode } from '../lib/theme'
import { api } from '../lib/api'
import type { SeedStatusResponse } from '../lib/types'

interface NavItem {
  to: string
  label: string
  icon: IconName
  exact?: boolean
}

const SIDEBAR_STORAGE_KEY = 'docnum.sidebarCollapsed'

function readInitialCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY)
    if (saved === '1') return true
    if (saved === '0') return false
  } catch (e) {
    // ignore storage errors
  }
  try {
    return window.innerWidth < 1100
  } catch (e) {
    return false
  }
}

export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode())
  useEffect(() => watchThemeMode((m) => setMode(m)), [])
  useEffect(() => watchSystemTheme(() => {
    if (getThemeMode() === 'system') applyThemeMode('system')
  }), [])
  const icon = mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'monitor'
  return (
    <button
      type="button"
      className="btn btn-ghost topbar-control-btn"
      data-testid="theme-toggle"
      aria-label={'主题：' + themeLabel(mode) + '（点击切换）'}
      onClick={() => {
        const n = nextThemeMode(mode)
        setMode(n)
        applyThemeMode(n)
      }}
      style={{ color: 'var(--fg)' }}
    >
      <Icon name={icon} size={16} />
      <span className="topbar-control-label" style={{ fontSize: 12 }}>{themeLabel(mode)}</span>
    </button>
  )
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { me, user, workspaces, currentWorkspace, currentWorkspaceId, isAdmin, isSuperAdmin, logout, selectWorkspace } = useAuth()
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsBtnRef = useRef<HTMLButtonElement>(null)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getThemeMode())
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => watchThemeMode((m) => setThemeMode(m)), [])

  useEffect(() => {
    setSettingsOpen(false)
  }, [location.pathname])

  const seedQueryEnabled = isSuperAdmin
  const [seedEnabled, setSeedEnabled] = useState(false)
  useEffect(() => {
    if (!seedQueryEnabled) {
      setSeedEnabled(false)
      return
    }
    let cancelled = false
    api
      .get<SeedStatusResponse>('/admin/seed/status')
      .then((res) => {
        if (!cancelled) setSeedEnabled(!!res.enabled)
      })
      .catch(() => {
        if (!cancelled) setSeedEnabled(false)
      })
    return () => {
      cancelled = true
    }
  }, [seedQueryEnabled, location.pathname])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch (e) {
        // ignore storage errors
      }
      return next
    })
  }

  const mainNav: NavItem[] = [
    { to: '/apply', label: '申请文号', icon: 'apply' },
    { to: '/my', label: '我的申请', icon: 'my' },
  ]
  if (isAdmin) {
    mainNav.push(
      { to: '/review', label: '审核管理', icon: 'review' },
      { to: '/templates', label: '模板管理', icon: 'template' },
      { to: '/imports/history', label: '历史导入', icon: 'import' },
      { to: '/numbers', label: '号池看板', icon: 'pool' },
      { to: '/exports', label: '记录导出', icon: 'export' }
    )
    if (currentWorkspaceId) {
      mainNav.push({ to: '/workspaces/' + currentWorkspaceId + '/members', label: '工作区成员', icon: 'members' })
    }
  }

  const sysNav: NavItem[] = []
  if (isSuperAdmin) {
    sysNav.push(
      { to: '/admin/users', label: '用户管理', icon: 'users' },
      { to: '/admin/workspaces', label: '工作区管理', icon: 'workspace' },
      { to: '/admin/audit', label: '审计与备份', icon: 'audit' }
    )
    if (seedEnabled) {
      sysNav.push({ to: '/admin/seed', label: '测试数据', icon: 'seed' })
    }
  }

  const wsOptions = workspaces.map((w) => ({
    value: String(w.id),
    label: w.name + (w.status === 'disabled' ? '（已停用）' : ''),
    hint: isSuperAdmin ? (w.isAdmin ? '全部工作区' : '') : '',
  }))

  const renderNavItem = (item: NavItem) => (
    <Tooltip key={item.to} label={item.label} placement="right" delay={200} offset={22} disabled={!collapsed}>
      <NavLink
        to={item.to}
        end={item.exact || item.to === '/'}
        className={({ isActive }) => 'nav-link' + (isActive ? ' nav-link-active' : '')}
      >
        <span className="nav-icon-slot">
          <Icon name={item.icon} size={20} />
        </span>
        <span className="nav-label">{item.label}</span>
      </NavLink>
    </Tooltip>
  )

  return (
    <div className="app-root" data-sidebar-collapsed={collapsed ? 'true' : 'false'}>
      <div className="app-bg-glow" />
      <aside className="sidebar-shell" data-collapsed={collapsed ? 'true' : 'false'} aria-label="主导航">
        <div className="sidebar-brand">
          <div className="brand-logo">
            <Icon name="logo" size={20} />
          </div>
          <div className="brand-text">
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--fg)', lineHeight: 1.25, whiteSpace: 'nowrap' }}>文号分配系统</div>
            <div style={{ fontSize: 11, color: 'var(--fg-muted)', lineHeight: 1.3, whiteSpace: 'nowrap' }}>docnum-hub</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {renderNavItem({ to: '/', label: '工作台首页', icon: 'pool', exact: true })}
          {mainNav.map(renderNavItem)}
          {sysNav.length > 0 && (
            <div className="nav-section-label" aria-hidden={collapsed}>系统管理</div>
          )}
          {sysNav.map(renderNavItem)}
          <div className="sidebar-divider" />
          {renderNavItem({ to: '/settings', label: '个人设置', icon: 'settings' })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-offline-note" aria-label="离线内网 · Chrome 84+">
            <span className="nav-icon-slot">
              <Icon name="shield" size={20} />
            </span>
            <span className="nav-label">离线内网 · Chrome 84+</span>
          </div>
          <button
            type="button"
            className="sidebar-collapse-btn"
            data-testid="sidebar-collapse-toggle"
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}
          >
            <span className="collapse-chevron">
              <Icon name="chevronLeft" size={20} />
            </span>
            <span className="nav-label">{collapsed ? '展开侧边栏' : '收起侧边栏'}</span>
          </button>
        </div>
      </aside>

      <div className="app-shell" data-sidebar-collapsed={collapsed ? 'true' : 'false'}>
        <header className="topbar">
          <div className="topbar-left">
            <div style={{ width: 224, maxWidth: '100%', minWidth: 0, flexShrink: 1 }}>
              {wsOptions.length > 0 ? (
                <Select
                  value={String(currentWorkspaceId || '')}
                  options={wsOptions}
                  onChange={(v) => selectWorkspace(Number(v))}
                  placeholder="选择工作区"
                  aria-label="切换工作区"
                  style={{ width: '100%' }}
                  id="workspace-switcher"
                  prefix={<Icon name="workspace" size={16} style={{ color: 'var(--fg-muted)' }} />}
                />
              ) : (
                <span style={{ fontSize: 13, color: 'var(--fg-muted)' }}>未加入工作区</span>
              )}
            </div>
            {isSuperAdmin && <Badge kind="primary">全部工作区可见</Badge>}
            {currentWorkspace && currentWorkspace.status === 'disabled' && <Badge kind="danger">当前工作区已停用</Badge>}
          </div>

          <div className="topbar-right">
            <ThemeToggleInner mode={themeMode} setMode={setThemeMode} />
            <button
              ref={settingsBtnRef}
              type="button"
              className="btn btn-ghost topbar-control-btn"
              data-testid="settings-entry"
              aria-label="设置：外观与主题色"
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((v) => !v)}
              style={{ color: settingsOpen ? 'var(--primary)' : 'var(--fg)', background: settingsOpen ? 'var(--primary-soft)' : undefined }}
            >
              <Icon name="settings" size={16} />
              <span className="topbar-control-label" style={{ fontSize: 12 }}>设置</span>
            </button>
            <div className="topbar-user-block">
              <div className="topbar-avatar">{(user?.displayName || '?').slice(0, 1)}</div>
              <div className="topbar-user-meta" style={{ lineHeight: 1.25 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--fg)' }}>{user?.displayName}</div>
                <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>
                  {isSuperAdmin ? '超级管理员' : currentWorkspace?.myRole === 'workspace_admin' ? '工作区管理员' : '普通成员'}
                  {' · '}
                  {user?.username}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost topbar-control-btn"
              aria-label="退出登录"
              data-testid="logout-button"
              onClick={async () => {
                await logout()
                navigate('/login', { replace: true })
              }}
            >
              <Icon name="logout" size={16} />
              <span className="topbar-control-label">退出</span>
            </button>
          </div>
        </header>

        <main className="page-container" style={{ position: 'relative', zIndex: 2 }}>
          {me ? children : null}
        </main>
      </div>

      <SettingsPopover
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        anchorRef={settingsBtnRef as React.RefObject<HTMLElement>}
        onOpenSettingsPage={() => navigate('/settings')}
      />
    </div>
  )
}

function ThemeToggleInner({ mode, setMode }: { mode: ThemeMode; setMode: (m: ThemeMode) => void }) {
  useEffect(() => {
    return watchSystemTheme(() => {
      if (getThemeMode() === 'system') applyThemeMode('system')
    })
  }, [])
  const icon = mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'monitor'
  return (
    <button
      type="button"
      className="btn btn-ghost topbar-control-btn"
      data-testid="theme-toggle"
      aria-label={'主题：' + themeLabel(mode) + '（点击切换）'}
      onClick={() => {
        const n = nextThemeMode(mode)
        setMode(n)
        applyThemeMode(n)
      }}
      style={{ color: 'var(--fg)' }}
    >
      <Icon name={icon} size={16} />
      <span className="topbar-control-label" style={{ fontSize: 12 }}>{themeLabel(mode)}</span>
    </button>
  )
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth()
  const location = useLocation()
  if (loading) {
    return (
      <div className="page-container" style={{ padding: 'var(--s-6)' }}>
        <div className="skeleton" style={{ height: 28, width: 240, marginBottom: 'var(--s-6)' }} />
        <SkeletonCards count={3} />
      </div>
    )
  }
  if (!me) {
    const next = location.pathname + location.search
    return <Navigate to={'/login?next=' + encodeURIComponent(next)} replace />
  }
  return <Layout>{children}</Layout>
}

export function GuardSuperAdmin({ children }: { children: React.ReactNode }) {
  const { isSuperAdmin } = useAuth()
  if (!isSuperAdmin) {
    return <ForbiddenPanel title="仅超级管理员可访问" description="该页面涉及全局用户、工作区或系统安全设置，需要超级管理员权限。" />
  }
  return <>{children}</>
}

export function GuardWorkspaceAdmin({ children }: { children: React.ReactNode }) {
  const { isAdmin, currentWorkspace } = useAuth()
  if (!currentWorkspace) {
    return <ForbiddenPanel title="尚未加入任何工作区" description="请联系超级管理员将你加入相应工作区后再试。" />
  }
  if (!isAdmin) {
    return <ForbiddenPanel description="此功能仅对当前工作区管理员或超级管理员开放，你仍可前往「申请文号」或「我的申请」使用业务功能。" />
  }
  return <>{children}</>
}

export function NoWorkspaceGuard({ children }: { children: React.ReactNode }) {
  const { currentWorkspace, isSuperAdmin } = useAuth()
  if (!currentWorkspace) {
    return (
      <ForbiddenPanel
        title="尚未加入任何工作区"
        description={isSuperAdmin ? '请先前往「工作区管理」创建或选择一个工作区。' : '你的账号尚未被分配任何工作区，请联系超级管理员将你添加为工作区成员。'}
      />
    )
  }
  return <>{children}</>
}

export function HomeRedirect() {
  return <Navigate to="/apply" replace />
}

export function BrandLink() {
  return <Link to="/apply">文号分配系统</Link>
}
