import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { PoolStat } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime } from '../lib/format'
import { Badge, Button, EmptyState, ProgressBar, SkeletonCards, StatusBadge } from '../components/ui'
import { GuardWorkspaceAdmin, NoWorkspaceGuard } from '../components/Layout'
import { Icon } from '../components/icons'

export default function NumbersPage() {
  return (
    <NoWorkspaceGuard>
      <GuardWorkspaceAdmin>
        <NumbersInner />
      </GuardWorkspaceAdmin>
    </NoWorkspaceGuard>
  )
}

function NumbersInner() {
  const { currentWorkspaceId: wsId, currentWorkspace } = useAuth()
  const query = useQuery({
    queryKey: ['pool-stats', wsId],
    queryFn: () => api.get<{ items: PoolStat[] }>('/workspaces/' + wsId + '/numbers'),
    enabled: wsId > 0,
    refetchInterval: 15000,
  })

  const stats = query.data?.items || []
  const sumAllocated = stats.reduce((acc, s) => acc + s.allocatedCount, 0)
  const sumReserved = stats.reduce((acc, s) => acc + s.reservedCount, 0)
  const sumAvailable = stats.reduce((acc, s) => acc + s.availableCount, 0)
  const sumPlaceholder = stats.reduce((acc, s) => acc + (s.placeholderCount || 0), 0)

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">号池看板</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            {currentWorkspace?.name} · 每 15 秒自动刷新，数据更新于 {formatDateTime(new Date(query.dataUpdatedAt || Date.now()).toISOString())}
          </p>
        </div>
        <Button variant="secondary" loading={query.isFetching} onClick={() => query.refetch()} icon={<Icon name="refresh" size={16} />}>
          立即刷新
        </Button>
      </div>

      {query.isLoading ? (
        <SkeletonCards count={4} />
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 'var(--s-4)', marginBottom: 'var(--s-6)' }}>
            <div className="card card-padded">
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>正式已分配（allocated）</div>
              <div className="text-mono-num" style={{ fontSize: 28, fontWeight: 700, color: 'var(--primary)', marginTop: 'var(--s-1)' }}>{sumAllocated}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>含已导入历史号 {sumPlaceholder > 0 ? '（含断档占位 ' + sumPlaceholder + '）' : ''}</div>
            </div>
            <div className="card card-padded">
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>待审核占用（reserved）</div>
              <div className="text-mono-num" style={{ fontSize: 28, fontWeight: 700, color: 'var(--warning)', marginTop: 'var(--s-1)' }}>{sumReserved}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>申请即占号，审核中锁定</div>
            </div>
            <div className="card card-padded">
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>回池可用（available）</div>
              <div className="text-mono-num" style={{ fontSize: 28, fontWeight: 700, color: 'var(--success)', marginTop: 'var(--s-1)' }}>{sumAvailable}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>下次申请优先取最小号</div>
            </div>
            <div className="card card-padded">
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>断档占位（只读保留）</div>
              <div className="text-mono-num" style={{ fontSize: 28, fontWeight: 700, color: 'var(--fg)', marginTop: 'var(--s-1)' }}>{sumPlaceholder}</div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>防止在线发号撞历史断档</div>
            </div>
          </div>

          <div className="card" style={{ padding: 'var(--s-4)' }} data-dense={stats.length > 50 ? 'true' : 'false'}>
            <h2 className="section-title">各模板号池明细</h2>
            <div className="table-shell">
              <div className="table-scroll">
                <table className="ui-table" data-testid="pool-table">
                  <thead>
                    <tr>
                      <th>模板 / 状态</th>
                      <th>新号游标</th>
                      <th>已分配</th>
                      <th>占用中</th>
                      <th>回池可用</th>
                      <th>前 20 个回池可用号</th>
                      <th>上限使用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <EmptyState compact title="当前工作区暂无模板号池数据" description="创建模板后将自动生成号池记录。" />
                        </td>
                      </tr>
                    ) : (
                      stats.map((s) => (
                        <tr key={s.templateId} data-pool-tpl={s.templateId}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{s.templateName}</div>
                            <div style={{ marginTop: 'var(--s-1)' }}><StatusBadge status={s.status} /></div>
                          </td>
                          <td>
                            <div className="text-mono-num" style={{ fontSize: 18, fontWeight: 700, color: 'var(--primary)' }}>{s.nextNumber}</div>
                            <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>下一个新号（未回池时）</div>
                          </td>
                          <td>
                            <span className="text-mono-num">{s.allocatedCount}</span>
                            {s.placeholderCount > 0 && <div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>含占位 {s.placeholderCount}</div>}
                          </td>
                          <td><span className="text-mono-num">{s.reservedCount}</span></td>
                          <td>
                            <Badge kind={s.availableCount > 0 ? 'success' : 'neutral'}>{s.availableCount}</Badge>
                          </td>
                          <td>
                            {s.availableNumbers && s.availableNumbers.length > 0 ? (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--s-1)', maxWidth: 280 }}>
                                {s.availableNumbers.slice(0, 20).map((n) => (
                                  <Badge key={n} kind="success">{n}</Badge>
                                ))}
                                {s.availableCount > s.availableNumbers.length && (
                                  <span style={{ fontSize: 11, color: 'var(--fg-muted)' }}>等共 {s.availableCount} 个</span>
                                )}
                              </div>
                            ) : (
                              <span style={{ color: 'var(--fg-muted)' }}>—</span>
                            )}
                          </td>
                          <td style={{ minWidth: 140 }}>
                            {s.maxNumber > 0 ? (
                              <div>
                                <div style={{ fontSize: 12, marginBottom: 'var(--s-1)' }}>{s.allocatedCount + s.reservedCount} / {s.maxNumber}</div>
                                <ProgressBar value={((s.allocatedCount + s.reservedCount) / s.maxNumber) * 100} />
                              </div>
                            ) : (
                              <span style={{ color: 'var(--fg-muted)', fontSize: 12 }}>不限</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
