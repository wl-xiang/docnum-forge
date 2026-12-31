import React, { useState } from 'react'
import { api } from '../lib/api'
import type { AuthResult } from '../lib/types'
import { useAuth } from '../lib/auth'
import { validatePassword } from '../lib/validate'
import { Alert, Button, TextInput, useToast } from '../components/ui'
import { Icon } from '../components/icons'
import { AccentSettings } from '../components/AccentSettings'

export default function SettingsPage() {
  const { me, acceptAuth } = useAuth()
  const toast = useToast()
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [err, setErr] = useState('')
  const [okMsg, setOkMsg] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setOkMsg('')
    if (!oldPwd) return setErr('请输入当前密码')
    const pwErr = validatePassword(newPwd)
    if (pwErr) return setErr('新密码不符合要求：' + pwErr)
    if (newPwd !== confirmPwd) return setErr('两次输入的新密码不一致')
    if (oldPwd === newPwd) return setErr('新密码不能与当前密码相同')

    setLoading(true)
    try {
      const res = await api.post<AuthResult>('/auth/change-password', { oldPassword: oldPwd, newPassword: newPwd })
      await acceptAuth(res) // stores new token issued after token_version + 1, refreshes me
      setOldPwd('')
      setNewPwd('')
      setConfirmPwd('')
      setOkMsg('密码已成功更新！当前浏览器已自动切换为新令牌，其他设备的登录状态已失效。')
      toast.success('密码已更新')
    } catch (error) {
      toast.error(error)
      setErr(error instanceof Error ? error.message : '修改密码失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">个人设置</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>管理外观与主题色、账户信息及登录密码，外观配置即时生效并保存在当前浏览器。</p>
        </div>
      </div>

      <div className="card card-pad-4" data-testid="settings-appearance-card" style={{ marginBottom: 'var(--s-4)' }}>
        <h2 className="section-title">外观与主题色</h2>
        <p style={{ color: 'var(--fg-muted)', fontSize: 12, margin: 'calc(-1 * var(--s-2)) 0 var(--s-3)' }}>
          支持浅色 / 深色 / 跟随系统模式，以及 6 组预设主题色、自定义取色盘与精确 HEX 输入；正文与按钮文字对比度均按 WCAG AA 校验。
        </p>
        <AccentSettings wide />
      </div>

      <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }}>
        <h2 className="section-title">账户信息</h2>
        <div className="filter-grid filter-grid-3">
          <div>
            <span className="field-label">登录名</span>
            <div className="inner-surface" style={{ padding: 'var(--s-2) var(--s-3)', fontSize: 14 }}><strong>{me?.username}</strong></div>
          </div>
          <div>
            <span className="field-label">显示姓名</span>
            <div className="inner-surface" style={{ padding: 'var(--s-2) var(--s-3)', fontSize: 14 }}><strong>{me?.displayName}</strong></div>
          </div>
          <div>
            <span className="field-label">系统角色</span>
            <div className="inner-surface" style={{ padding: 'var(--s-2) var(--s-3)', fontSize: 14 }}>
              {me?.isSuperAdmin ? '超级管理员' : '普通用户'}
            </div>
          </div>
        </div>
      </div>

      <div className="card card-pad-4">
        <h2 className="section-title">修改登录密码</h2>
        <Alert tone="info">修改密码成功后，服务端会将密码版本号递增，除本浏览器自动换发的新令牌外，其他已登录会话都会立即失效。</Alert>

        {err && (
          <div style={{ marginTop: 'var(--s-4)' }}><Alert tone="danger">{err}</Alert></div>
        )}
        {okMsg && (
          <div style={{ marginTop: 'var(--s-4)' }}><Alert tone="success">{okMsg}</Alert></div>
        )}

        <form onSubmit={handleSubmit} style={{ marginTop: 'var(--s-4)' }}>
          <div className="filter-grid filter-grid-3">
            <TextInput
              label="当前密码"
              type="password"
              required
              value={oldPwd}
              onChange={(e) => setOldPwd(e.target.value)}
              autoComplete="current-password"
              data-testid="old-password"
            />
            <TextInput
              label="新密码"
              type="password"
              required
              hint="8–72 字节，建议包含大小写字母与数字"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              autoComplete="new-password"
              data-testid="new-password-input"
            />
            <TextInput
              label="确认新密码"
              type="password"
              required
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              autoComplete="new-password"
              data-testid="confirm-password-input"
            />
          </div>
          <div style={{ marginTop: 'var(--s-4)' }}>
            <Button variant="primary" type="submit" loading={loading} icon={<Icon name="lock" size={16} />} data-testid="change-password-submit">
              保存新密码
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
