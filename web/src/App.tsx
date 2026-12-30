import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider, useAuth } from './lib/auth'
import { ToastProvider, Button } from './components/ui'
import { ErrorBoundary } from './components/ErrorBoundary'
import { RequireAuth, GuardWorkspaceAdmin, GuardSuperAdmin } from './components/Layout'
import SetupPage from './pages/SetupPage'
import LoginPage from './pages/LoginPage'
import ApplyPage from './pages/ApplyPage'
import MyApplicationsPage from './pages/MyApplicationsPage'
import ReviewPage from './pages/ReviewPage'
import TemplatesPage from './pages/TemplatesPage'
import HistoryImportPage from './pages/HistoryImportPage'
import NumbersPage from './pages/NumbersPage'
import ExportPage from './pages/ExportPage'
import WorkspaceMembersPage from './pages/WorkspaceMembersPage'
import AdminUsersPage from './pages/AdminUsersPage'
import AdminWorkspacesPage from './pages/AdminWorkspacesPage'
import AdminAuditPage from './pages/AdminAuditPage'
import AdminSeedPage from './pages/AdminSeedPage'
import SettingsPage from './pages/SettingsPage'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        const st = (error as { status?: number })?.status
        if (st === 401 || st === 403 || st === 404 || st === 409) return false
        return failureCount < 1
      },
      refetchOnWindowFocus: false,
      staleTime: 5000,
    },
    mutations: {
      retry: false,
    },
  },
})

function ProtectedRoutes() {
  const location = useLocation()
  return (
    <RequireAuth>
      <ErrorBoundary resetKey={location.pathname}>
        <Routes>
          <Route path="apply" element={<ApplyPage />} />
          <Route path="my" element={<MyApplicationsPage />} />
          <Route path="review" element={<GuardWorkspaceAdmin><ReviewPage /></GuardWorkspaceAdmin>} />
          <Route path="templates" element={<GuardWorkspaceAdmin><TemplatesPage /></GuardWorkspaceAdmin>} />
          <Route path="imports/history" element={<GuardWorkspaceAdmin><HistoryImportPage /></GuardWorkspaceAdmin>} />
          <Route path="numbers" element={<GuardWorkspaceAdmin><NumbersPage /></GuardWorkspaceAdmin>} />
          <Route path="exports" element={<GuardWorkspaceAdmin><ExportPage /></GuardWorkspaceAdmin>} />
          <Route path="workspaces/:id/members" element={<WorkspaceMembersPage />} />
          <Route path="admin/users" element={<GuardSuperAdmin><AdminUsersPage /></GuardSuperAdmin>} />
          <Route path="admin/workspaces" element={<GuardSuperAdmin><AdminWorkspacesPage /></GuardSuperAdmin>} />
          <Route path="admin/audit" element={<GuardSuperAdmin><AdminAuditPage /></GuardSuperAdmin>} />
          <Route path="admin/seed" element={<GuardSuperAdmin><AdminSeedPage /></GuardSuperAdmin>} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundInner />} />
        </Routes>
      </ErrorBoundary>
    </RequireAuth>
  )
}

function NotFoundInner() {
  const { me } = useAuth()
  return (
    <div className="card card-padded" style={{ maxWidth: 520, margin: 'var(--s-10) auto', textAlign: 'center' }}>
      <div style={{ fontSize: 40, fontWeight: 700, color: 'var(--primary)' }}>404</div>
      <h2 style={{ fontSize: 18, margin: 'var(--s-3) 0' }}>页面不存在</h2>
      <p style={{ color: 'var(--fg-muted)', fontSize: 13 }}>你访问的地址有误或已被移动。请通过左侧导航继续操作。</p>
      <div style={{ marginTop: 'var(--s-4)' }}>
        <a href={me ? '/apply' : '/login'} style={{ textDecoration: 'none' }}>
          <Button variant="primary">返回首页</Button>
        </a>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <AuthProvider>
            <ErrorBoundary resetKey="app">
              <Routes>
                <Route path="/setup" element={<SetupPage />} />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/" element={<Navigate to="/apply" replace />} />
                <Route path="/*" element={<ProtectedRoutes />} />
              </Routes>
            </ErrorBoundary>
          </AuthProvider>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  )
}
