import React, { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '../lib/api'
import type { SetupStatus } from '../lib/types'
import { useAuth } from '../lib/auth'
import { Button, Alert, TextInput } from '../components/ui'
import { AppearanceEntry } from '../components/AppearanceEntry'
import { Icon } from '../components/icons'

export default function LoginPage() {
  const { me, login, refreshMe } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const nextParam = params.get('next')
  const next = nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/apply'

  const setupQuery = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => api.get<SetupStatus>('/setup/status'),
    staleTime: 30000,
  })

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState('')
  const [loading, setLoading] = useState(false)
  const usernameRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (me) {
      navigate(next, { replace: true })
    }
  }, [me, navigate, next])

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setServerError('')
    const errs: Record<string, string> = {}
    if (!username.trim()) errs.username = '请输入登录名'
    if (!password) errs.password = '请输入密码'
    setErrors(errs)
    if (errs.username) return usernameRef.current?.focus()
    if (errs.password) return passwordRef.current?.focus()

    setLoading(true)
    try {
      await login(username.trim(), password)
      await refreshMe()
      navigate(next, { replace: true })
    } catch (err) {
      setServerError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ minHeight: '100vh', position: 'relative' }}>
      <div className="app-bg-glow" />
      <div style={{ position: 'absolute', top: 16, right: 24, zIndex: 10 }}>
        <AppearanceEntry />
      </div>
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--s-6)' }}>
        <div style={{ width: '100%', maxWidth: 920, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 'var(--s-8)', alignItems: 'center' }}>
          <div style={{ padding: 'var(--s-6)' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--s-3)', marginBottom: 'var(--s-6)' }}>
              <div style={{ width: 40, height: 40, borderRadius: 'var(--r-md)', background: 'var(--primary-btn-bg)', color: 'var(--primary-btn-fg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <Icon name="logo" size={20} />
              </div>
              <span style={{ fontSize: 16, color: 'var(--fg-muted)', fontWeight: 500, lineHeight: 1.4 }}>离线内网文号管理平台</span>
            </div>
            <h1 style={{ fontSize: 32, fontWeight: 700, lineHeight: 1.3, margin: 0, color: 'var(--fg)' }}>文号分配系统</h1>
            <p style={{ fontSize: 14, color: 'var(--fg-muted)', lineHeight: 1.7, marginTop: 'var(--s-4)', maxWidth: 420 }}>
              规范化文号申请、审核与号池管理。最小可用号优先分配，回池与历史导入严格防重，全程审计留痕，支持断网离线运行。
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-3)', marginTop: 'var(--s-6)', fontSize: 13, color: 'var(--fg-muted)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
                <Icon name="check" size={16} style={{ color: 'var(--success)' }} /> 申请即占号，撤销/驳回/作废自动回池
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
                <Icon name="check" size={16} style={{ color: 'var(--success)' }} /> 幂等提交防重号，历史导入零冲突
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
                <Icon name="check" size={16} style={{ color: 'var(--success)' }} /> 单文件部署，数据本地留存
              </div>
            </div>
          </div>

          <div className="card card-padded">
            <h2 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 var(--s-1)', color: 'var(--fg)' }}>账号登录</h2>
            <div style={{ fontSize: 13, color: 'var(--fg-muted)', marginBottom: 'var(--s-6)' }}>请输入你的内网登录账号与密码</div>

            {setupQuery.data?.needSetup && (
              <Alert tone="warning" title="系统尚未初始化" className="">
                <div>
                  首次使用请先完成超级管理员初始化。初始化令牌见服务启动控制台 <code>[setup]</code> 日志。
                </div>
                <div style={{ marginTop: 'var(--s-2)' }}>
                  <Link to="/setup" style={{ color: 'inherit', fontWeight: 600, textDecoration: 'underline' }}>
                    前往首次初始化页面 →
                  </Link>
                </div>
              </Alert>
            )}

            {serverError && (
              <div style={{ marginTop: setupQuery.data?.needSetup ? 'var(--s-4)' : 0, marginBottom: 'var(--s-4)' }}>
                <Alert tone="danger">{serverError}</Alert>
              </div>
            )}

            <form onSubmit={onSubmit} noValidate style={{ marginTop: setupQuery.data?.needSetup ? 'var(--s-4)' : 0 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
                <TextInput
                  ref={usernameRef}
                  label="登录名"
                  required
                  autoComplete="username"
                  placeholder="请输入登录名"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  error={errors.username}
                  data-testid="login-username"
                />
                <div>
                  <TextInput
                    ref={passwordRef}
                    type={showPwd ? 'text' : 'password'}
                    label="密码"
                    required
                    autoComplete="current-password"
                    placeholder="请输入密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    error={errors.password}
                    data-testid="login-password"
                  />
                  <div style={{ marginTop: 'var(--s-2)', display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowPwd((s) => !s)} style={{ height: 24, fontSize: 12 }}>
                      {showPwd ? '隐藏密码' : '显示密码'}
                    </button>
                  </div>
                </div>
              </div>
              <Button variant="primary" type="submit" loading={loading} style={{ width: '100%', marginTop: 'var(--s-4)' }} data-testid="login-submit">
                登 录
              </Button>
            </form>
          </div>
        </div>
      </div>
    </div>
  )
}
