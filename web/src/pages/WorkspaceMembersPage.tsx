import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { Member, Workspace } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime, roleLabel } from '../lib/format'
import { Badge, EmptyState, ForbiddenPanel, SkeletonRows, StatusBadge } from '../components/ui'

export default function WorkspaceMembersPage() {
  const params = useParams()
  const routeWsId = Number(params.id || 0)
  const { me, isSuperAdmin, workspaces } = useAuth()

  const listQuery = useQuery({
    queryKey: ['members', routeWsId],
    queryFn: () => api.get<{ items: Member[] }>('/workspaces/' + routeWsId + '/members'),
    enabled: routeWsId > 0,
    retry: false,
  })

  const wsListQuery = useQuery({
    queryKey: ['workspaces', 'list'],
    queryFn: () => api.get<{ items: Workspace[] }>('/workspaces'),
    enabled: isSuperAdmin,
  })

  // Client-side capability check first: ordinary members cannot view member list (§7.1: 管理员只读).
  const currentUserWs = (workspaces || []).filter((w) => w.id === routeWsId)[0]
  const wsDetailQuery = useQuery({
    queryKey: ['workspace', routeWsId],
    queryFn: () => api.get<Workspace>('/workspaces/' + routeWsId),
    enabled: routeWsId > 0,
    retry: false,
  })
  const wsInfo = wsDetailQuery.data || currentUserWs
  const wsMetaList = wsListQuery.data?.items || workspaces
  const matchedMeta = wsMetaList.filter((w) => w.id === routeWsId)[0]
  const canView = !!me && (isSuperAdmin || !!wsInfo?.isAdmin || currentUserWs?.isAdmin || wsInfo?.myRole === 'workspace_admin' || currentUserWs?.myRole === 'workspace_admin')

  const items = listQuery.data?.items || []

  if (me && !canView) {
    return (
      <div>
        <div className="page-header">
          <div>
            <h1 className="page-title">工作区成员</h1>
            <p style={{ color: 'var(--fg-muted)' }}>工作区 ID #{routeWsId}</p>
          </div>
        </div>
        <ForbiddenPanel title="成员列表仅管理员可查看" description="普通成员无权查看工作区成员名册。如需调整成员或角色，请联系工作区管理员或超级管理员。" />
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">工作区成员</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            {wsInfo?.name || matchedMeta?.name || '工作区 #' + routeWsId} · 成员名册只读（成员增删改请由超级管理员在「工作区管理」操作）。
          </p>
        </div>
        <Badge kind="primary">{items.length} 名成员</Badge>
      </div>

      <div className="card" style={{ padding: 'var(--s-4)' }}>
        {listQuery.isError ? (
          <ForbiddenPanel title="无法读取成员列表" description={listQuery.error instanceof Error ? listQuery.error.message : '加载失败'} />
        ) : (
          <div className="table-shell">
            <div className="table-scroll">
              <table className="ui-table" data-testid="members-table">
                <thead>
                  <tr>
                    <th>姓名</th>
                    <th>登录账号</th>
                    <th>角色</th>
                    <th>账号状态</th>
                    <th>加入时间</th>
                  </tr>
                </thead>
                <tbody>
                  {listQuery.isLoading ? (
                    <SkeletonRows rows={5} cols={5} />
                  ) : items.length === 0 ? (
                    <tr>
                      <td colSpan={5}><EmptyState compact title="该工作区暂无成员" description="超级管理员可在「工作区管理」为该工作区添加成员。" /></td>
                    </tr>
                  ) : (
                    items.map((m) => (
                      <tr key={m.userId}>
                        <td style={{ fontWeight: 600 }}>{m.displayName}</td>
                        <td className="text-mono-num">{m.username}</td>
                        <td>
                          <Badge kind={m.role === 'workspace_admin' ? 'primary' : 'neutral'}>{roleLabel(m.role)}</Badge>
                        </td>
                        <td><StatusBadge status={m.isActive ? 'active' : 'disabled'} /></td>
                        <td>{formatDateTime(m.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
