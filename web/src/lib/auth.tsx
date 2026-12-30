import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { AuthResult, Me, User, Workspace } from './types'
import { api, apiRequest, clearToken, getToken, setToken } from './api'

const WS_KEY = 'docnum.lastWorkspace'

interface AuthContextValue {
  user: User | null
  me: Me | null
  workspaces: Workspace[]
  currentWorkspace: Workspace | null
  currentWorkspaceId: number
  isSuperAdmin: boolean
  isAdmin: boolean // super admin OR workspace admin in current workspace
  loading: boolean
  login: (username: string, password: string) => Promise<User>
  logout: () => Promise<void>
  acceptAuth: (res: AuthResult) => Promise<void>
  refreshMe: () => Promise<Me | null>
  selectWorkspace: (id: number) => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [currentWsId, setCurrentWsId] = useState<number>(0)
  const [loading, setLoading] = useState<boolean>(true)

  const resolveSelectedWs = useCallback((list: Workspace[], preferred?: number) => {
    if (!list || list.length === 0) return 0
    const cand = preferred || (typeof preferred === 'undefined' ? 0 : 0)
    let saved = cand
    if (!saved) {
      try {
        saved = Number(localStorage.getItem(WS_KEY) || 0)
      } catch (e) {
        saved = 0
      }
    }
    if (saved && list.some((w) => w.id === saved)) return saved
    const active = list.filter((w) => w.status === 'active')[0]
    return (active || list[0]).id
  }, [])

  const refreshMe = useCallback(async (): Promise<Me | null> => {
    if (!getToken()) {
      setMe(null)
      setCurrentWsId(0)
      setLoading(false)
      return null
    }
    try {
      const data = await apiRequest<Me>('/auth/me', { skipAuthRedirect: true })
      setMe(data)
      setCurrentWsId((prev) => resolveSelectedWs(data.workspaces || [], prev || undefined))
      return data
    } catch (err) {
      const status = (err as { status?: number })?.status
      if (status === 401) {
        clearToken()
      }
      setMe(null)
      setCurrentWsId(0)
      return null
    } finally {
      setLoading(false)
    }
  }, [resolveSelectedWs])

  useEffect(() => {
    refreshMe()
    const onUnauth = () => {
      setMe(null)
      setCurrentWsId(0)
    }
    window.addEventListener('auth:unauthorized', onUnauth)
    return () => window.removeEventListener('auth:unauthorized', onUnauth)
  }, [refreshMe])

  const selectWorkspace = useCallback(
    (id: number) => {
      setCurrentWsId(id)
      try {
        localStorage.setItem(WS_KEY, String(id))
      } catch (e) {
        // ignore
      }
    },
    []
  )

  useEffect(() => {
    if (currentWsId) {
      try {
        localStorage.setItem(WS_KEY, String(currentWsId))
      } catch (e) {
        // ignore
      }
    }
  }, [currentWsId])

  const login = useCallback(async (username: string, password: string): Promise<User> => {
    const res = await api.post<AuthResult>('/auth/login', { username, password }, { skipAuthRedirect: true })
    setToken(res.token)
    return res.user
  }, [])

  const logout = useCallback(async (): Promise<void> => {
    try {
      if (getToken()) {
        await api.post('/auth/logout', {})
      }
    } catch (e) {
      // local logout proceeds regardless
    }
    clearToken()
    setMe(null)
    setCurrentWsId(0)
  }, [])

  const acceptAuth = useCallback(
    async (res: AuthResult): Promise<void> => {
      setToken(res.token)
      await refreshMe()
    },
    [refreshMe]
  )

  const workspaces = useMemo(() => me?.workspaces || [], [me])
  const currentWorkspace = useMemo(
    () => workspaces.filter((w) => w.id === currentWsId)[0] || null,
    [workspaces, currentWsId]
  )
  const isSuperAdmin = !!me?.isSuperAdmin
  const isAdmin = !!currentWorkspace && (isSuperAdmin || currentWorkspace.isAdmin || currentWorkspace.myRole === 'workspace_admin')

  const value = useMemo<AuthContextValue>(
    () => ({
      user: me ? { id: me.id, username: me.username, displayName: me.displayName, isSuperAdmin: me.isSuperAdmin, isActive: me.isActive, createdAt: me.createdAt, updatedAt: me.updatedAt } : null,
      me,
      workspaces,
      currentWorkspace,
      currentWorkspaceId: currentWorkspace ? currentWorkspace.id : 0,
      isSuperAdmin,
      isAdmin,
      loading,
      login,
      logout,
      acceptAuth,
      refreshMe,
      selectWorkspace,
    }),
    [me, workspaces, currentWorkspace, isSuperAdmin, isAdmin, loading, login, logout, acceptAuth, refreshMe, selectWorkspace]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
