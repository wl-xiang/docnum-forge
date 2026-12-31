import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadFile } from '../lib/api'
import type {
  Page,
  User,
  UserImportCommitResult,
  UserImportPreview,
} from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime, roleLabel } from '../lib/format'
import { generatePassword } from '../lib/uuid'
import { validateDisplayName, validatePassword, validateUsername } from '../lib/validate'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Modal,
  Pagination,
  ProgressBar,
  Select,
  SkeletonRows,
  StatusBadge,
  Switch,
  TextInput,
  useToast,
} from '../components/ui'
import { GuardSuperAdmin } from '../components/Layout'
import { Icon } from '../components/icons'
import { TestBadge } from '../components/TestBadge'

export default function AdminUsersPage() {
  return (
    <GuardSuperAdmin>
      <AdminUsersInner />
    </GuardSuperAdmin>
  )
}

function AdminUsersInner() {
  const { me } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState('')
  const [kwInput, setKwInput] = useState('')
  const [status, setStatus] = useState('all')
  const [superFilter, setSuperFilter] = useState('')

  const [createOpen, setCreateOpen] = useState(false)
  const [cUser, setCUser] = useState('')
  const [cName, setCName] = useState('')
  const [cPwd, setCPwd] = useState('')
  const [cSuper, setCSuper] = useState(false)
  const [cErr, setCErr] = useState('')

  const [editUser, setEditUser] = useState<User | null>(null)
  const [editName, setEditName] = useState('')

  const [confirmAct, setConfirmAct] = useState<{
    title: string
    message: string
    danger?: boolean
    run: () => Promise<unknown>
    okText: string
  } | null>(null)

  const [pwdModal, setPwdModal] = useState<{ username: string; password: string; title: string } | null>(null)
  const [resetTarget, setResetTarget] = useState<User | null>(null)
  const [resetPwdInput, setResetPwdInput] = useState('')
  const [importOpen, setImportOpen] = useState(false)

  const qs = new URLSearchParams({ page: String(page), pageSize: '20', status })
  if (keyword) qs.set('keyword', keyword)
  if (superFilter) qs.set('isSuperAdmin', superFilter)

  const listQuery = useQuery({
    queryKey: ['admin-users', page, keyword, status, superFilter],
    queryFn: () => api.get<Page<User>>('/users?' + qs.toString()),
  })

  const items = listQuery.data?.items || []
  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin-users'] })

  const createMut = useMutation({
    mutationFn: () => api.post<User>('/users', { username: cUser.trim(), displayName: cName.trim(), password: cPwd, isSuperAdmin: cSuper }),
    onSuccess: (u) => {
      toast.success('用户 ' + u.displayName + '（' + u.username + '）已创建')
      setCreateOpen(false)
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const updateMut = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, unknown> }) => api.put<User>('/users/' + id, body),
    onSuccess: () => invalidate(),
    onError: (err) => toast.error(err),
  })

  const resetMut = useMutation({
    mutationFn: ({ id, pwd }: { id: number; pwd: string }) =>
      api.post<{ password: string }>('/users/' + id + '/reset-password', { password: pwd }),
    onSuccess: (res, vars) => {
      const target = items.filter((u) => u.id === vars.id)[0]
      setPwdModal({ username: target?.username || String(vars.id), password: res.password, title: '密码重置成功（旧登录态已失效）' })
      setResetTarget(null)
    },
    onError: (err) => toast.error(err),
  })

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">用户管理</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>全局账号管理 · 停用或重置密码会立即吊销旧令牌；至少保留一名启用的超级管理员。</p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
          <Button variant="secondary" onClick={() => setImportOpen(true)} data-testid="open-user-import">
            <Icon name="import" size={16} /> 批量导入用户
          </Button>
          <Button variant="primary" icon={<Icon name="plus" size={16} />} onClick={() => { setCUser(''); setCName(''); setCPwd(generatePassword(12)); setCSuper(false); setCErr(''); setCreateOpen(true) }} data-testid="create-user-btn">
            新建用户
          </Button>
        </div>
      </div>

      <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }}>
        <div className="filter-grid filter-grid-4">
          <TextInput label="账号 / 姓名" placeholder="模糊搜索，回车查询" value={kwInput} onChange={(e) => setKwInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setKeyword(kwInput.trim()); setPage(1) } }} />
          <Select label="账号状态" value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={[{ value: 'all', label: '全部' }, { value: 'active', label: '启用中' }, { value: 'disabled', label: '已停用' }]} />
          <Select label="超级管理员" value={superFilter} onChange={(v) => { setSuperFilter(v); setPage(1) }} options={[{ value: '', label: '全部用户' }, { value: 'true', label: '仅超级管理员' }, { value: 'false', label: '非超级管理员' }]} />
          <div className="filter-actions">
            <Button variant="primary" onClick={() => { setKeyword(kwInput.trim()); setPage(1) }}>查询</Button>
            <Button variant="secondary" onClick={() => { setKeyword(''); setKwInput(''); setStatus('all'); setSuperFilter(''); setPage(1) }}>重置</Button>
          </div>
        </div>
      </div>

      <div className="card card-pad-4">
        <div className="table-shell">
          <div className="table-scroll">
            <table className="ui-table cols-7" data-testid="admin-users-table">
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>登录账号</th>
                  <th>角色权限</th>
                  <th>所属工作区</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {listQuery.isLoading ? (
                  <SkeletonRows rows={6} cols={7} />
                ) : items.length === 0 ? (
                  <tr><td colSpan={7}><EmptyState compact title="没有符合条件的用户" /></td></tr>
                ) : (
                  items.map((u) => (
                    <tr key={u.id} data-user-row={u.username}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{u.displayName}{u.id === me?.id && <span style={{ marginLeft: 6 }}><Badge kind="primary">我</Badge></span>}<TestBadge show={u.isTest} /></div>
                      </td>
                      <td className="text-mono-num" style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{u.username}</td>
                      <td>
                        {u.isSuperAdmin ? (
                          <Badge kind="primary">超级管理员</Badge>
                        ) : (u.workspaceRoles || []).length === 0 ? (
                          <Badge kind="neutral">未加入工作区</Badge>
                        ) : (u.workspaceRoles || []).some((r) => r.role === 'workspace_admin') ? (
                          <Badge kind="primary">管理员</Badge>
                        ) : (
                          <Badge kind="neutral">普通成员</Badge>
                        )}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>
                        {(u.workspaceRoles || []).length === 0 ? (
                          <span>{u.isSuperAdmin ? '全部工作区（超管）' : '—'}</span>
                        ) : (
                          <>
                            {(u.workspaceRoles || []).map((r) => r.workspaceName).join('、')}
                            {(u.workspaceRoles || []).length > 2 ? ' 等 ' + (u.workspaceRoles || []).length + ' 个工作区' : ''}
                          </>
                        )}
                      </td>
                      <td><StatusBadge status={u.isActive ? 'active' : 'disabled'} /></td>
                      <td>{formatDateTime(u.createdAt)}</td>
                      <td className="col-actions">
                        <Button size="sm" variant="ghost" onClick={() => { setEditUser(u); setEditName(u.displayName) }}>编辑</Button>
                        <Button size="sm" variant="secondary" onClick={() => { setResetTarget(u); setResetPwdInput('') }}>重置密码</Button>
                        <Button
                          size="sm"
                          variant={u.isActive ? 'danger-outline' : 'secondary'}
                          onClick={() =>
                            setConfirmAct({
                              title: u.isActive ? '确认停用该用户？' : '确认启用该用户？',
                              message: u.isActive
                                ? '停用后「' + u.displayName + '（' + u.username + '）」将立即被踢下线且无法登录（旧 JWT 立即失效），已有业务数据保留。确认停用？'
                                : '启用后「' + u.displayName + '」可重新登录系统。',
                              danger: u.isActive,
                              okText: u.isActive ? '确认停用' : '确认启用',
                              run: async () => {
                                await updateMut.mutateAsync({ id: u.id, body: { isActive: !u.isActive } })
                                toast.success(u.isActive ? '账号已停用并踢下线' : '账号已启用')
                              },
                            })
                          }
                        >
                          {u.isActive ? '停用' : '启用'}
                        </Button>
                        {u.isSuperAdmin ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setConfirmAct({
                                title: '撤销超级管理员权限？',
                                message: '撤销后「' + u.displayName + '」将失去全局超管权限，仅保留其所在工作区内的角色权限。确认撤销？',
                                danger: true,
                                okText: '确认撤销超管',
                                run: async () => {
                                  await api.post('/users/' + u.id + '/revoke-super', {})
                                  toast.success('已撤销超管权限')
                                  invalidate()
                                },
                              })
                            }
                          >
                            撤销超管
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setConfirmAct({
                                title: '授予超级管理员权限？',
                                message: '授予后「' + u.displayName + '（' + u.username + '）」将拥有全部工作区与系统管理权限，请谨慎操作。',
                                okText: '确认授予超管',
                                run: async () => {
                                  await api.post('/users/' + u.id + '/grant-super', {})
                                  toast.success('已授予超级管理员权限')
                                  invalidate()
                                },
                              })
                            }
                          >
                            授予超管
                          </Button>
                        )}
                        {!u.isActive && (
                          <Button
                            size="sm"
                            variant="danger-outline"
                            data-testid={'delete-user-btn-' + u.id}
                            onClick={() =>
                              setConfirmAct({
                                title: '确认永久删除该用户？',
                                message:
                                  '删除后「' + u.displayName + '（' + u.username + '）」的账号将被永久移除且无法恢复，' +
                                  '其工作区成员关系同时解除；该用户的历史申请与审计记录仍按原有快照保留。确认删除？',
                                danger: true,
                                okText: '确认删除',
                                run: async () => {
                                  await api.del('/users/' + u.id)
                                  toast.success('用户已删除')
                                  invalidate()
                                },
                              })
                            }
                          >
                            删除
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <Pagination page={page} pageSize={20} total={listQuery.data?.total || 0} onChange={setPage} />
      </div>

      {/* Create user modal */}
      <Modal
        open={createOpen}
        title="新建用户"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button
              variant="primary"
              loading={createMut.isPending}
              data-testid="submit-create-user"
              onClick={() => {
                const errs = validateUsername(cUser) || validateDisplayName(cName) || validatePassword(cPwd)
                if (errs) return setCErr(errs)
                setCErr('')
                createMut.mutate()
              }}
            >
              创建用户
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
          {cErr && <Alert tone="danger">{cErr}</Alert>}
          <TextInput label="登录名" required value={cUser} onChange={(e) => setCUser(e.target.value)} placeholder="4–32 位小写字母、数字、_ . -" hint="创建后自动转为小写，登录名不可修改" data-testid="new-username" />
          <TextInput label="显示姓名" required value={cName} onChange={(e) => setCName(e.target.value)} placeholder="真实姓名" data-testid="new-displayname" />
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 'var(--s-2)', alignItems: 'start' }}>
            <TextInput label="初始密码" required value={cPwd} onChange={(e) => setCPwd(e.target.value)} data-testid="new-password" hint="请记录该初始密码并告知用户，首次登录后建议前往「个人设置」修改。" />
            <div className="inline-field-action">
              <Button variant="secondary" onClick={() => setCPwd(generatePassword(12))}>随机生成</Button>
            </div>
          </div>
          <Checkbox checked={cSuper} onChange={setCSuper} label="同时授予超级管理员权限" />
        </div>
      </Modal>

      {/* Edit display name modal */}
      <Modal
        open={!!editUser}
        title={'编辑用户 · ' + (editUser?.username || '')}
        onClose={() => setEditUser(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditUser(null)}>取消</Button>
            <Button
              variant="primary"
              loading={updateMut.isPending}
              onClick={async () => {
                const err = validateDisplayName(editName)
                if (err) return toast.toast('warning', err)
                try {
                  await updateMut.mutateAsync({ id: editUser!.id, body: { displayName: editName.trim() } })
                  toast.success('显示名称已更新')
                  setEditUser(null)
                } catch (e) {
                  // toast handled in updateMut onError
                }
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <TextInput label="显示姓名" value={editName} onChange={(e) => setEditName(e.target.value)} />
      </Modal>

      {/* Reset password modal */}
      <Modal
        open={!!resetTarget}
        title={'重置密码 · ' + (resetTarget?.username || '')}
        onClose={() => setResetTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setResetTarget(null)}>取消</Button>
            <Button
              variant="primary"
              loading={resetMut.isPending}
              onClick={() => resetTarget && resetMut.mutate({ id: resetTarget.id, pwd: resetPwdInput.trim() })}
            >
              确认重置
            </Button>
          </>
        }
      >
        <Alert tone="warning">重置密码后，该用户当前所有登录会话立即失效（token_version +1），需使用新密码重新登录。</Alert>
        <div style={{ marginTop: 'var(--s-4)' }}>
          <TextInput label="新密码（留空则由系统随机生成 12 位密码）" value={resetPwdInput} onChange={(e) => setResetPwdInput(e.target.value)} placeholder="8–72 字节；留空自动生成" />
        </div>
      </Modal>

      {/* Generated password display once */}
      <Modal
        open={!!pwdModal}
        title={pwdModal?.title || '密码已生成'}
        onClose={() => setPwdModal(null)}
        footer={<Button variant="primary" onClick={() => setPwdModal(null)}>我已保存，关闭</Button>}
      >
        {pwdModal && (
          <div>
            <Alert tone="warning" title="请立即复制并妥善保存">此密码仅在此弹窗展示一次，关闭后无法再次查看明文。</Alert>
            <div style={{ marginTop: 'var(--s-4)', background: 'var(--table-bg)', borderRadius: 'var(--r-lg)', border: '1px solid var(--line-strong)', padding: 'var(--s-4)', textAlign: 'center' }}>
              <div style={{ fontSize: 13, color: 'var(--fg-muted)' }}>登录名：{pwdModal.username}</div>
              <div data-testid="generated-password" style={{ fontSize: 24, fontWeight: 700, marginTop: 'var(--s-2)', fontFamily: 'monospace' }}>{pwdModal.password}</div>
            </div>
            <div style={{ marginTop: 'var(--s-4)', display: 'flex', justifyContent: 'center' }}>
              <Button variant="primary" onClick={async () => { await navigator.clipboard?.writeText?.(pwdModal.password).catch(() => {}); toast.success('已尝试复制到剪贴板') }}>复制密码</Button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!confirmAct}
        title={confirmAct?.title || ''}
        message={confirmAct?.message}
        danger={confirmAct?.danger}
        confirmText={confirmAct?.okText}
        loading={confirmAct !== null && updateMut.isPending}
        onCancel={() => setConfirmAct(null)}
        onConfirm={async () => {
          if (!confirmAct) return
          try {
            await confirmAct.run()
            setConfirmAct(null)
          } catch (e) {
            toast.error(e)
            setConfirmAct(null)
          }
        }}
      />

      {importOpen && <UserImportModal onClose={() => setImportOpen(false)} onDone={() => invalidate()} />}
    </div>
  )
}

/* ------------------------------ User Import Modal ------------------------------ */

function UserImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<UserImportPreview | null>(null)
  const [result, setResult] = useState<UserImportCommitResult | null>(null)
  const [uniformPwd, setUniformPwd] = useState('')
  const [allOrNothing, setAllOrNothing] = useState(true)

  const previewMut = useMutation({
    mutationFn: (f: File) => api.upload<UserImportPreview>('/users/import/preview', f, undefined, 120000),
    onSuccess: (res) => {
      setPreview(res)
      setResult(null)
      toast.success('预校验完成：通过 ' + res.passCount + '，警告 ' + res.warningCount + '，失败 ' + res.failCount)
    },
    onError: (err) => toast.error(err),
  })

  const commitMut = useMutation({
    mutationFn: () =>
      api.post<UserImportCommitResult>(
        '/users/import/commit',
        { previewToken: preview?.previewToken, allOrNothing, uniformPassword: uniformPwd.trim() },
        { timeoutMs: 120000 }
      ),
    onSuccess: (res) => {
      setResult(res)
      onDone()
      toast.success('用户导入完成：成功入库 ' + res.importedCount + ' 人')
    },
    onError: (err) => toast.error(err),
  })

  return (
    <Modal
      open
      title="批量导入用户"
      width={960}
      onClose={onClose}
      preventClose={previewMut.isPending || commitMut.isPending}
      footer={<Button variant="secondary" onClick={onClose} disabled={previewMut.isPending || commitMut.isPending}>关闭</Button>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--s-3)', background: 'var(--table-bg)', padding: 'var(--s-3)', borderRadius: 'var(--r-lg)', border: '1px solid var(--line)' }}>
          <div style={{ fontSize: 13 }}>
            <strong>第 1 步：</strong>下载标准 4 列模板（姓名、登录名、工作区、角色），带批注的示例行自动跳过。
          </div>
          <Button size="sm" variant="secondary" onClick={() => downloadFile('/users/import/template', '用户批量导入模板.xlsx').then(() => toast.success('模板已下载')).catch((e) => toast.error(e))} data-testid="download-user-template">
            下载导入模板
          </Button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', flexWrap: 'wrap' }}>
          <label className="btn btn-secondary">
            选择 .xlsx 文件
            <input type="file" accept=".xlsx" data-testid="user-import-file" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files && e.target.files[0]; setFile(f || null); setPreview(null); setResult(null) }} />
          </label>
          <span style={{ fontSize: 13, color: file ? 'var(--fg)' : 'var(--fg-muted)' }}>{file ? file.name : '未选择文件'}</span>
          <Button variant="primary" loading={previewMut.isPending} disabled={!file || previewMut.isPending} data-testid="user-import-preview-btn" onClick={() => file && previewMut.mutate(file)}>
            上传并预校验
          </Button>
        </div>

        {previewMut.isPending && (
          <div><ProgressBar indeterminate /><div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-1)' }}>正在解析并预校验账号（预哈希 bcrypt 不占锁），请稍候…</div></div>
        )}

        {preview && (
          <div data-testid="user-import-preview-panel">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--s-2)', marginBottom: 'var(--s-3)' }}>
              <Badge kind="neutral">总行数 {preview.totalRows}</Badge>
              <Badge kind="success">通过 {preview.passCount}</Badge>
              <Badge kind="warning">警告 {preview.warningCount}</Badge>
              <Badge kind="danger">失败 {preview.failCount}</Badge>
              <Badge kind="primary">超管人数 {preview.superAdminCount}</Badge>
              <Badge kind="neutral">跳过示例 {preview.skippedExamples}</Badge>
            </div>

            {preview.superAdminCount > 0 && (
              <div style={{ marginBottom: 'var(--s-3)' }}>
                <Alert tone="warning" title={'包含 ' + preview.superAdminCount + ' 名超级管理员'}>
                  角色列填写“超级管理员/超管”的账号导入后将拥有全局最高权限。若同时指定工作区，其 super_admin 角色保留并同时加入该工作区管理员角色。
                </Alert>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--s-2)' }}>
              <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>逐行预校验明细（预览有效期至 {formatDateTime(preview.expiresAt)}）</span>
              <Button size="sm" variant="ghost" onClick={() => downloadFile('/users/import/preview/report?previewToken=' + encodeURIComponent(preview.previewToken), '用户导入预校验报告.xlsx').catch((e) => toast.error(e))}>下载预校验报告</Button>
            </div>
            <div className="table-shell">
              <div className="table-scroll" style={{ maxHeight: 260 }}>
                <table className="ui-table cols-7">
                  <thead>
                    <tr><th>行号</th><th>姓名</th><th>账号</th><th>工作区</th><th>角色</th><th>结果</th><th>说明</th></tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r) => (
                      <tr key={r.row} data-user-row-result={r.result}>
                        <td>{r.row}</td>
                        <td>{r.displayName}</td>
                        <td>{r.username}</td>
                        <td>{r.workspace || '—'}</td>
                        <td>{r.roleLabel || roleLabel(r.role)}</td>
                        <td>
                          {r.result === 'pass' && <Badge kind="success">通过</Badge>}
                          {r.result === 'warning' && <Badge kind="warning">警告</Badge>}
                          {r.result === 'fail' && <Badge kind="danger">失败</Badge>}
                        </td>
                        <td style={{ fontSize: 12, color: r.result === 'fail' ? 'var(--danger)' : r.result === 'warning' ? 'var(--warning)' : 'var(--fg-muted)' }}>
                          {r.message || (r.errors && r.errors.join('；')) || (r.warnings && r.warnings.join('；')) || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ marginTop: 'var(--s-4)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 'var(--s-4)', alignItems: 'start' }}>
              <TextInput
                label="统一初始密码（可选）"
                value={uniformPwd}
                onChange={(e) => setUniformPwd(e.target.value)}
                placeholder="留空则每人随机生成 12 位初始密码"
                hint="填写时须为 8–72 字节；所有导入账号共用此初始密码"
              />
              <div>
                <div className="field-label">提交期冲突处理策略</div>
                <div style={{ height: 36, display: 'flex', alignItems: 'center' }}>
                  <Switch checked={allOrNothing} onChange={setAllOrNothing} label="冲突整单回滚（allOrNothing）" />
                </div>
              </div>
            </div>

            <div style={{ marginTop: 'var(--s-4)', display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
              <Button variant="primary" loading={commitMut.isPending} disabled={preview.validCount === 0 || !!result || commitMut.isPending} onClick={() => commitMut.mutate()} data-testid="user-import-commit-btn">
                {result ? '本批次已导入（防重复提交锁定）' : '确认导入（可导入 ' + preview.validCount + ' 人）'}
              </Button>
              <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>导入期间请勿重复点击；预校验失败行不会入库。</span>
            </div>
          </div>
        )}

        {result && (
          <div data-testid="user-import-result" style={{ background: 'var(--table-bg)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-lg)', padding: 'var(--s-4)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--s-3)' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--success)' }}>
                  成功导入 {result.importedCount} 人 · 跳过冲突 {result.skippedCount} 人 · 预校验失败 {result.failedCount} 人
                  {result.replayed && <span style={{ marginLeft: 'var(--s-2)' }}><Badge kind="primary">幂等回放</Badge></span>}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-1)' }}>耗时 {result.elapsedMs} ms · 请立即下载初始密码凭证并妥善分发（也可直接查看下表明文）。</div>
              </div>
              <Button variant="primary" onClick={() => downloadFile('/users/import/credentials?previewToken=' + encodeURIComponent(result.previewToken), '导入账号初始密码凭证.xlsx').then(() => toast.success('凭证文件已开始下载，请妥善保管')).catch((e) => toast.error(e))} data-testid="download-credentials-btn">
                <Icon name="key" size={16} /> 下载初始密码凭证 (.xlsx)
              </Button>
            </div>
            {result.credentials.length > 0 && (
              <div className="table-shell" style={{ marginTop: 'var(--s-3)' }}>
                <div className="table-scroll" style={{ maxHeight: 200 }}>
                  <table className="ui-table cols-3">
                    <thead><tr><th>登录名</th><th>姓名</th><th>初始密码</th></tr></thead>
                    <tbody>
                      {result.credentials.slice(0, 50).map((c) => (
                        <tr key={c.username}><td>{c.username}</td><td>{c.displayName}</td><td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{c.initialPassword}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
