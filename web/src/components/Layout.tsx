import React, { useEffect, useState } from 'react'
import { Link, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { Icon } from './icons'
import type { IconName } from './icons'
import { Badge, ForbiddenPanel, Select, SkeletonCards } from './ui'
import { getThemeMode, nextThemeMode, applyThemeMode, themeLabel, watchSystemTheme, type ThemeMode } from '../lib/theme'
import { api } from '../lib/api'
import type { SeedStatusResponse } from '../lib/types'

interface NavItem {
  to: string
  label: string
  icon: IconName
  exact?: boolean
}

export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode())
  useEffect(() => {
    applyThemeMode(mode)
  }, [mode])
  useEffect(() => {
    return watchSystemTheme(() => {
      if (getThemeMode() === 'system') {
        applyThemeMode('system')
      }
    })
  }, [])
  const icon = mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'monitor'
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      data-testid="theme-toggle"
      title={'主题：' + themeLabel(mode) + '（点击切换）'}
      onClick={() => {
        const n = nextThemeMode(mode)
        setMode(n)
        applyThemeMode(n)
      }}
      style={{ color: 'var(--fg)', gap: 'var(--s-2)', minWidth: 96 }}
    >
      <Icon name={icon} size={16} />
      <span style={{ fontSize: 12 }}>{themeLabel(mode)}</span>
    </button>
  )
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { me, user, workspaces, currentWorkspace, currentWorkspaceId, isAdmin, isSuperAdmin, logout, selectWorkspace } = useAuth()
  const [collapsed, setCollapsed] = useState(false)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getThemeMode())
  const navigate = useNavigate()
  const location = useLocation()

  // Sync local theme mode label when toggled from ThemeToggle via storage/custom event.
  useEffect(() => {
    const id = setInterval(() => {
      const m = getThemeMode()
      setThemeMode((prev) => (prev === m ? prev : m))
    }, 1000)
    return () => clearInterval(id)
  }, [])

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
    <NavLink
      key={item.to}
      to={item.to}
      className="nav-link"
      style={({ isActive }) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--s-3)',
        height: 40,
        padding: collapsed ? '0' : '0 var(--s-3)',
        justifyContent: collapsed ? 'center' : 'flex-start',
        marginBottom: 'var(--s-1)',
        borderRadius: 'var(--r-md)',
        textDecoration: 'none',
        fontSize: 14,
        color: isActive ? 'var(--primary)' : 'var(--fg-muted)',
        background: isActive ? 'var(--primary-soft)' : 'transparent',
        fontWeight: isActive ? 600 : 500,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
      })}
      title={collapsed ? item.label : undefined}
    >
      <Icon name={item.icon} size={20} />
      {!collapsed && <span>{item.label}</span>}
    </NavLink>
  )

  return (
    <div style={{ position: 'relative', minHeight: '100vh' }}>
      <div className="app-bg-glow" />
      {/* Sidebar: 220px / collapsed 64px */}
      <aside
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          bottom: 0,
          width: collapsed ? 64 : 220,
          background: 'var(--glass-bg)',
          WebkitBackdropFilter: 'blur(var(--glass-blur))',
          backdropFilter: 'blur(var(--glass-blur))',
          borderRight: '1px solid var(--glass-border)',
          zIndex: 30,
          display: 'flex',
          flexDirection: 'column',
          transition: 'width 0.2s ease',
        }}
      >
        <div
          style={{
            height: 56,
            display: 'flex',
            alignItems: 'center',
            justifyContent: collapsed ? 'center' : 'flex-start',
            padding: collapsed ? '0' : '0 var(--s-4)',
            borderBottom: '1px solid var(--line)',
            gap: 'var(--s-2)',
          }}
        >
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 'var(--r-md)',
              background: 'var(--primary-btn-bg)',
              color: 'var(--primary-btn-fg)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="logo" size={20} />
          </div>
          {!collapsed && (
            <div style={{ overflow: 'hidden' }}>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--fg)', lineHeight: 1.2, whiteSpace: 'nowrap' }}>文号分配系统</div>
              <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>docnum-hub</div>
            </div>
          )}
        </div>

        <nav style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: 'var(--s-3) var(--s-2)' }}>
          {renderNavItem({ to: '/', label: '工作台首页', icon: 'pool', exact: true })}
          {mainNav.map(renderNavItem)}
          {sysNav.length > 0 && !collapsed && (
            <div style={{ margin: 'var(--s-4) var(--s-3) var(--s-2)', fontSize: 12, color: 'var(--fg-muted)', fontWeight: 600 }}>系统管理</div>
          )}
          {sysNav.map(renderNavItem)}
          <div style={{ borderTop: '1px solid var(--line)', margin: 'var(--s-3) var(--s-2)' }} />
          {renderNavItem({ to: '/settings', label: '个人设置', icon: 'settings' })}
        </nav>

        <div style={{ padding: 'var(--s-3)', borderTop: '1px solid var(--line)' }}>
          {!collapsed && (
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
              <Icon name="shield" size={16} />
              <span>离线内网 · Chrome 84+</span>
            </div>
          )}
        </div>
      </aside>

      {/* Topbar + main */}
      <div style={{ marginLeft: collapsed ? 64 : 220, transition: 'margin-left 0.2s ease', position: 'relative', zIndex: 1 }}>
        <header
          style={{
            position: 'sticky',
            top: 0,
            height: 56,
            background: 'var(--glass-bg)',
            WebkitBackdropFilter: 'blur(var(--glass-blur))',
            backdropFilter: 'blur(var(--glass-blur))',
            borderBottom: '1px solid var(--glass-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 var(--s-6)',
            gap: 'var(--s-4)',
            zIndex: 25,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', minWidth: 0, flex: 1 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
              onClick={() => setCollapsed((c) => !c)}
              style={{ padding: '0 var(--s-2)' }}
            >
              <Icon name="menu" size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', minWidth: 200, maxWidth: 380 }}>
              <Icon name="workspace" size={16} style={{ color: 'var(--fg-muted)', flexShrink: 0 }} />
              {wsOptions.length > 0 ? (
                <Select
                  value={String(currentWorkspaceId || '')}
                  options={wsOptions}
                  onChange={(v) => selectWorkspace(Number(v))}
                  placeholder="选择工作区"
                  style={{ minWidth: 200 }}
                  id="workspace-switcher"
                />
              ) : (
                <span style={{ fontSize: 13, color: 'var(--fg-muted)' }}>未加入工作区</span>
              )}
            </div>
            {isSuperAdmin && <Badge kind="primary">全部工作区可见</Badge>}
            {currentWorkspace && currentWorkspace.status === 'disabled' && <Badge kind="danger">当前工作区已停用</Badge>}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
            <ThemeToggleInner mode={themeMode} setMode={setThemeMode} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', paddingLeft: 'var(--s-3)', borderLeft: '1px solid var(--line)' }}>
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 9999,
                  background: 'var(--primary-soft)',
                  color: 'var(--primary)',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 13,
                }}
              >
                {(user?.displayName || '?').slice(0, 1)}
              </div>
              <div style={{ lineHeight: 1.25 }}>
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
              className="btn btn-ghost btn-sm"
              title="退出登录"
              data-testid="logout-button"
              onClick={async () => {
                await logout()
                navigate('/login', { replace: true })
              }}
            >
              <Icon name="logout" size={16} />
              <span>退出</span>
            </button>
          </div>
        </header>

        <main className="page-container" style={{ position: 'relative', zIndex: 2 }}>
          {me ? children : null}
        </main>
      </div>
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
      className="btn btn-ghost btn-sm"
      data-testid="theme-toggle"
      title={'主题：' + themeLabel(mode) + '（点击切换：跟随系统 → 浅色 → 深色）'}
      onClick={() => {
        const n = nextThemeMode(mode)
        setMode(n)
        applyThemeMode(n)
      }}
      style={{ color: 'var(--fg)', gap: 'var(--s-1)', minWidth: 108 }}
    >
      <Icon name={icon} size={16} />
      <span style={{ fontSize: 12 }}>{themeLabel(mode)}</span>
    </button>
  )
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { me, loading } = useAuth()
  const location = useLocation()
  if (loading) {
    return (
      <div className="page-container">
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
      <div className="card card-padded">
        <ForbiddenPanel
          title="尚未加入任何工作区"
          description={isSuperAdmin ? '请先前往「工作区管理」创建或选择一个工作区。' : '你的账号尚未被分配任何工作区，请联系超级管理员将你添加为工作区成员。'}
        />
      </div>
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
