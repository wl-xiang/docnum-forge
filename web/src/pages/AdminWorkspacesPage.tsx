import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { Member, Page, User, Workspace } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime, roleLabel } from '../lib/format'
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Modal,
  Select,
  SkeletonRows,
  StatusBadge,
  Textarea,
  TextInput,
  useToast,
} from '../components/ui'
import { GuardSuperAdmin } from '../components/Layout'
import { Icon } from '../components/icons'
import { TestBadge } from '../components/TestBadge'

export default function AdminWorkspacesPage() {
  return (
    <GuardSuperAdmin>
      <AdminWorkspacesInner />
    </GuardSuperAdmin>
  )
}

function AdminWorkspacesInner() {
  const { refreshMe } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const wsQuery = useQuery({
    queryKey: ['workspaces', 'admin-list'],
    queryFn: () => api.get<{ items: Workspace[] }>('/workspaces'),
  })
  const items = wsQuery.data?.items || []
  const [selectedId, setSelectedId] = useState<number>(0)
  useEffect(() => {
    if (items.length > 0 && !items.some((w) => w.id === selectedId)) {
      setSelectedId(items[0].id)
    }
  }, [items, selectedId])
  const selectedWs = items.filter((w) => w.id === selectedId)[0] || null

  const [modal, setModal] = useState<{ mode: 'create' | 'edit'; id?: number; name: string; description: string } | null>(null)
  const [confirmAct, setConfirmAct] = useState<{
    title: string
    message: string
    danger?: boolean
    run: () => Promise<void>
  } | null>(null)
  const [acting, setActing] = useState(false)

  // Member assignment for selected workspace
  const membersQuery = useQuery({
    queryKey: ['members', selectedId],
    queryFn: () => api.get<{ items: Member[] }>('/workspaces/' + selectedId + '/members'),
    enabled: selectedId > 0,
  })
  const allUsersQuery = useQuery({
    queryKey: ['admin-users-all'],
    queryFn: () => api.get<Page<User>>('/users?page=1&pageSize=100&status=active'),
    enabled: selectedId > 0,
  })

  const [addUserId, setAddUserId] = useState('')
  const [addRole, setAddRole] = useState('member')
  const [removeMember, setRemoveMember] = useState<Member | null>(null)

  const members = membersQuery.data?.items || []
  const candidateOptions = (allUsersQuery.data?.items || [])
    .filter((u) => !members.some((m) => m.userId === u.id))
    .map((u) => ({ value: String(u.id), label: u.displayName + '（' + u.username + '）' }))

  useEffect(() => {
    setAddUserId('')
  }, [selectedId])

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['workspaces'] })
    qc.invalidateQueries({ queryKey: ['members'] })
    qc.invalidateQueries({ queryKey: ['admin-users'] })
    refreshMe()
  }

  const saveMut = useMutation({
    mutationFn: (m: { mode: 'create' | 'edit'; id?: number; name: string; description: string }) => {
      if (m.mode === 'create') {
        return api.post<Workspace>('/workspaces', { name: m.name.trim(), description: m.description.trim() })
      }
      return api.put<Workspace>('/workspaces/' + m.id, { name: m.name.trim(), description: m.description.trim() })
    },
    onSuccess: () => {
      toast.success('工作区信息已保存')
      setModal(null)
      invalidateAll()
    },
    onError: (err) => toast.error(err),
  })

  const addMemberMut = useMutation({
    mutationFn: () => api.post('/workspaces/' + selectedId + '/members', { userId: Number(addUserId), role: addRole }),
    onSuccess: () => {
      toast.success('已添加工作区成员')
      setAddUserId('')
      invalidateAll()
    },
    onError: (err) => toast.error(err),
  })

  const roleMut = useMutation({
    mutationFn: ({ uid, role }: { uid: number; role: string }) =>
      api.put('/workspaces/' + selectedId + '/members/' + uid, { role }),
    onSuccess: () => {
      toast.success('成员角色已更新')
      invalidateAll()
    },
    onError: (err) => toast.error(err),
  })

  const removeMemberMut = useMutation({
    mutationFn: (uid: number) => api.del('/workspaces/' + selectedId + '/members/' + uid),
    onSuccess: () => {
      toast.success('已移除该成员')
      setRemoveMember(null)
      invalidateAll()
    },
    onError: (err) => toast.error(err),
  })

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">工作区管理</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>工作区组织与成员分配（停用代替删除，已有业务数据保留）。</p>
        </div>
        <Button variant="primary" icon={<Icon name="plus" size={16} />} onClick={() => setModal({ mode: 'create', name: '', description: '' })} data-testid="create-ws-btn">
          新建工作区
        </Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(360px, 1fr)', gap: 'var(--s-4)', alignItems: 'start' }}>
        <div className="card card-pad-4">
          <h2 className="section-title">工作区列表</h2>
          <div className="table-shell">
            <div className="table-scroll">
              <table className="ui-table cols-4" data-testid="workspaces-table">
                <thead>
                  <tr><th>名称</th><th>说明</th><th>状态</th><th className="col-actions">操作</th></tr>
                </thead>
                <tbody>
                  {wsQuery.isLoading ? (
                    <SkeletonRows rows={4} cols={4} />
                  ) : items.length === 0 ? (
                    <tr><td colSpan={4}><EmptyState compact title="暂无工作区" description="点击右上角新建第一个工作区。" /></td></tr>
                  ) : (
                    items.map((w) => {
                      const active = w.id === selectedId
                      return (
                        <tr key={w.id} data-ws-row={w.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedId(w.id)}>
                          <td>
                            <div style={{ fontWeight: active ? 700 : 600, color: active ? 'var(--primary)' : 'var(--fg)' }}>
                              {w.name} {active && <Badge kind="primary">当前选中</Badge>} <TestBadge show={w.isTest} />
                            </div>
                          </td>
                          <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{w.description || '—'}</td>
                          <td><StatusBadge status={w.status} /></td>
                          <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                            <Button size="sm" variant="secondary" onClick={() => setModal({ mode: 'edit', id: w.id, name: w.name, description: w.description })}>编辑</Button>
                            {w.status === 'active' ? (
                              <Button
                                size="sm"
                                variant="danger-outline"
                                onClick={() =>
                                  setConfirmAct({
                                    title: '确认停用这个工作区？',
                                    message: '停用后「' + w.name + '」的成员将不能新建申请或执行历史导入，但该工作区已有申请、文号与历史记录全部保留且可查询。确认停用？',
                                    danger: true,
                                    run: async () => {
                                      await api.put('/workspaces/' + w.id, { status: 'disabled' })
                                      toast.success('工作区已停用')
                                      invalidateAll()
                                    },
                                  })
                                }
                              >
                                停用
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={async () => {
                                  try {
                                    await api.put('/workspaces/' + w.id, { status: 'active' })
                                    toast.success('工作区已恢复启用')
                                    invalidateAll()
                                  } catch (err) {
                                    toast.error(err)
                                  }
                                }}
                              >
                                启用
                              </Button>
                            )}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="card card-padded" data-testid="member-assign-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--s-3)' }}>
            <h2 className="section-title" style={{ margin: 0 }}>成员分配 {selectedWs ? '· ' + selectedWs.name : ''}</h2>
            {selectedWs && (
              <Link to={'/workspaces/' + selectedWs.id + '/members'} style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
                只读名册视图 →
              </Link>
            )}
          </div>

          {!selectedWs ? (
            <EmptyState compact title="请先选择左侧工作区" />
          ) : (
            <>
              {selectedWs.status === 'disabled' && (
                <Alert tone="warning">该工作区处于停用状态，成员可查看但不可新建申请。</Alert>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-3)', marginTop: 'var(--s-3)', marginBottom: 'var(--s-4)' }}>
                <Select
                  label="添加系统用户（仅显示尚未加入此工作区的启用账号）"
                  placeholder={candidateOptions.length === 0 ? '无可添加的用户或已全部加入' : '选择要加入的用户'}
                  value={addUserId}
                  onChange={setAddUserId}
                  options={candidateOptions}
                />
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 'var(--s-3)', alignItems: 'start' }}>
                  <Select
                    label="分配角色"
                    value={addRole}
                    onChange={setAddRole}
                    options={[
                      { value: 'member', label: roleLabel('member') },
                      { value: 'workspace_admin', label: roleLabel('workspace_admin') },
                    ]}
                  />
                  <div className="inline-field-action">
                    <Button variant="primary" disabled={!addUserId} loading={addMemberMut.isPending} onClick={() => addMemberMut.mutate()} data-testid="add-member-btn">
                      添加成员
                    </Button>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginBottom: 'var(--s-2)' }}>当前成员（{members.length} 人，成员增删改仅超级管理员可操作）</div>
              <div className="table-shell">
                <div className="table-scroll" style={{ maxHeight: 380 }}>
                  <table className="ui-table cols-5">
                    <thead>
                      <tr><th>姓名</th><th>登录账号</th><th>加入时间</th><th>角色</th><th className="col-actions">操作</th></tr>
                    </thead>
                    <tbody>
                      {members.length === 0 ? (
                        <tr><td colSpan={5}><EmptyState compact title="暂无成员" /></td></tr>
                      ) : (
                        members.map((m) => (
                          <tr key={m.userId}>
                            <td style={{ fontWeight: 600 }}>{m.displayName}</td>
                            <td className="text-mono-num" style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{m.username}</td>
                            <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{formatDateTime(m.createdAt).slice(0, 10)}</td>
                            <td>
                              <Select
                                value={m.role}
                                onChange={(role) => roleMut.mutate({ uid: m.userId, role })}
                                options={[
                                  { value: 'member', label: roleLabel('member') },
                                  { value: 'workspace_admin', label: roleLabel('workspace_admin') },
                                ]}
                              />
                            </td>
                            <td className="col-actions">
                              <Button size="sm" variant="danger-outline" onClick={() => setRemoveMember(m)}>移除</Button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-2)' }}>
                角色说明：{roleLabel('workspace_admin')} 可审核、管理模板与导出；{roleLabel('member')} 可申请文号与撤销本人待审申请。
              </p>
            </>
          )}
        </div>
      </div>

      <Modal
        open={!!modal}
        title={modal?.mode === 'create' ? '新建工作区' : '编辑工作区'}
        onClose={() => setModal(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModal(null)}>取消</Button>
            <Button
              variant="primary"
              loading={saveMut.isPending}
              onClick={() => {
                if (!modal || !modal.name.trim()) return toast.toast('warning', '请输入工作区名称')
                saveMut.mutate(modal)
              }}
            >
              保存
            </Button>
          </>
        }
      >
        {modal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
            <TextInput label="工作区名称" required value={modal.name} onChange={(e) => setModal({ ...modal, name: e.target.value })} placeholder="例如：办公室、法制科" data-testid="ws-name-input" />
            <Textarea label="描述说明（选填）" value={modal.description} onChange={(e) => setModal({ ...modal, description: e.target.value })} placeholder="部门职责或使用范围说明" />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!confirmAct}
        title={confirmAct?.title || ''}
        message={confirmAct?.message}
        danger={confirmAct?.danger}
        loading={acting}
        onCancel={() => setConfirmAct(null)}
        onConfirm={async () => {
          if (!confirmAct) return
          setActing(true)
          try {
            await confirmAct.run()
            setConfirmAct(null)
          } catch (err) {
            toast.error(err)
          } finally {
            setActing(false)
          }
        }}
      />

      <ConfirmDialog
        open={!!removeMember}
        title="移除该工作区成员？"
        message={removeMember ? '移除后「' + removeMember.displayName + '（' + removeMember.username + '）」将失去此工作区的访问与申请权限（如非其他工作区管理员）。其历史已产生的申请与文号记录保留。确认移除？' : ''}
        danger
        confirmText="确认移除成员"
        loading={removeMemberMut.isPending}
        onCancel={() => setRemoveMember(null)}
        onConfirm={() => removeMember && removeMemberMut.mutate(removeMember.userId)}
      />
    </div>
  )
}
