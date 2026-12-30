import React, { useState } from 'react'
import { api } from '../lib/api'
import type { AuthResult } from '../lib/types'
import { useAuth } from '../lib/auth'
import { validatePassword } from '../lib/validate'
import { Alert, Button, TextInput, useToast } from '../components/ui'
import { Icon } from '../components/icons'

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
    <div style={{ maxWidth: 680, margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">个人设置</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>管理个人账户安全与登录密码。</p>
        </div>
      </div>

      <div className="card card-padded" style={{ marginBottom: 'var(--s-4)' }}>
        <h2 className="section-title">账户信息</h2>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--s-3)', fontSize: 14 }}>
          <div>登录名：<strong>{me?.username}</strong></div>
          <div>显示姓名：<strong>{me?.displayName}</strong></div>
          <div>系统角色：{me?.isSuperAdmin ? '超级管理员' : '普通用户'}</div>
        </div>
      </div>

      <div className="card card-padded">
        <h2 className="section-title">修改登录密码</h2>
        <Alert tone="info">修改密码成功后，服务端会将密码版本号递增，除本浏览器自动换发的新令牌外，其他已登录会话都会立即失效。</Alert>

        {err && (
          <div style={{ marginTop: 'var(--s-4)' }}><Alert tone="danger">{err}</Alert></div>
        )}
        {okMsg && (
          <div style={{ marginTop: 'var(--s-4)' }}><Alert tone="success">{okMsg}</Alert></div>
        )}

        <form onSubmit={handleSubmit} style={{ marginTop: 'var(--s-4)', display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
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
            label="新密码（8–72 字节，建议包含大小写字母与数字）"
            type="password"
            required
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
          <div>
            <Button variant="primary" type="submit" loading={loading} icon={<Icon name="lock" size={16} />} data-testid="change-password-submit">
              保存新密码
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
