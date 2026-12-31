import React, { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '../lib/api'
import type { AuthResult, SetupStatus } from '../lib/types'
import { useAuth } from '../lib/auth'
import { Button, Alert, TextInput } from '../components/ui'
import { AppearanceEntry } from '../components/AppearanceEntry'
import { Icon } from '../components/icons'
import { validateDisplayName, validatePassword, validateUsername } from '../lib/validate'

export default function SetupPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { acceptAuth } = useAuth()

  const statusQuery = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => api.get<SetupStatus>('/setup/status'),
  })

  const [token, setToken] = useState(params.get('token') || '')
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState('')

  const tokenRef = useRef<HTMLInputElement>(null)
  const usernameRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const confirmRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!token && params.get('token')) setToken(params.get('token') || '')
  }, [params, token])

  const mutation = useMutation({
    mutationFn: () =>
      api.post<AuthResult>(
        '/setup',
        { token: token.trim(), username: username.trim(), displayName: displayName.trim(), password, confirmPassword },
        { skipAuthRedirect: true }
      ),
    onSuccess: async (res) => {
      await acceptAuth(res)
      navigate('/apply', { replace: true })
    },
    onError: (err) => {
      setServerError(errorMessage(err))
    },
  })

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setServerError('')
    const errs: Record<string, string> = {}
    if (!token.trim()) errs.token = '请输入控制台 [setup] 输出的一次性初始化令牌'
    const uErr = validateUsername(username)
    if (uErr) errs.username = uErr
    const nErr = validateDisplayName(displayName)
    if (nErr) errs.displayName = nErr
    const pErr = validatePassword(password)
    if (pErr) errs.password = pErr
    if (confirmPassword !== password) errs.confirmPassword = '两次输入的密码不一致'
    setErrors(errs)
    if (errs.token) return tokenRef.current?.focus()
    if (errs.username) return usernameRef.current?.focus()
    if (errs.displayName) return nameRef.current?.focus()
    if (errs.password) return passwordRef.current?.focus()
    if (errs.confirmPassword) return confirmRef.current?.focus()
    mutation.mutate()
  }

  return (
    <div style={{ minHeight: '100vh', position: 'relative' }}>
      <div className="app-bg-glow" />
      <div style={{ position: 'absolute', top: 16, right: 24, zIndex: 10 }}>
        <AppearanceEntry />
      </div>
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--s-6)' }}>
        <div className="card card-padded" style={{ width: '100%', maxWidth: 520 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', marginBottom: 'var(--s-6)' }}>
            <div style={{ width: 44, height: 44, borderRadius: 'var(--r-lg)', background: 'var(--primary-btn-bg)', color: 'var(--primary-btn-fg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="shield" size={24} />
            </div>
            <div>
              <h1 className="page-title" style={{ fontSize: 22 }}>系统首次初始化</h1>
              <div style={{ fontSize: 13, color: 'var(--fg-muted)' }}>创建首个超级管理员账号 · 令牌单次有效</div>
            </div>
          </div>

          {statusQuery.isLoading && <div className="skeleton" style={{ height: 120 }} />}
          {statusQuery.data && !statusQuery.data.needSetup && (
            <Alert tone="success" title="系统已完成初始化">
              首个超级管理员已经创建，初始化入口已关闭。请直接前往登录页。
              <div style={{ marginTop: 'var(--s-3)' }}>
                <Link to="/login">
                  <Button variant="primary">前往登录</Button>
                </Link>
              </div>
            </Alert>
          )}

          {statusQuery.data && statusQuery.data.needSetup && (
            <form onSubmit={onSubmit} noValidate>
              <Alert tone="info" title="如何获取初始化令牌？" className="" >
                <span>
                  令牌在首次启动服务时打印在控制台 <code>[setup]</code> 日志行中（10 分钟内有效、单次使用、服务重启后失效）。也可提前以{' '}
                  <code>docnum-hub init-admin</code> 命令完成离线初始化。
                </span>
              </Alert>
              {serverError && (
                <div style={{ marginTop: 'var(--s-4)' }}>
                  <Alert tone="danger">{serverError}</Alert>
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)', marginTop: 'var(--s-4)' }}>
                <TextInput
                  ref={tokenRef}
                  label="初始化令牌"
                  required
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  error={errors.token}
                  placeholder="粘贴控制台输出的 setup token"
                  autoComplete="off"
                />
                <TextInput
                  ref={usernameRef}
                  label="管理员登录名"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  error={errors.username}
                  placeholder="4–32 位小写字母、数字、_ . -"
                  autoComplete="username"
                />
                <TextInput
                  ref={nameRef}
                  label="显示姓名"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  error={errors.displayName}
                  placeholder="例如：系统管理员"
                />
                <TextInput
                  ref={passwordRef}
                  type="password"
                  label="登录密码"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  error={errors.password}
                  hint="8–72 字节，建议字母、数字与符号组合"
                  autoComplete="new-password"
                />
                <TextInput
                  ref={confirmRef}
                  type="password"
                  label="确认密码"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  error={errors.confirmPassword}
                  autoComplete="new-password"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'var(--s-6)' }}>
                <Link to="/login" style={{ color: 'var(--primary)', fontSize: 13, textDecoration: 'none' }}>
                  已有账号？返回登录
                </Link>
                <Button variant="primary" type="submit" loading={mutation.isPending} data-testid="setup-submit">
                  完成初始化并登录
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
