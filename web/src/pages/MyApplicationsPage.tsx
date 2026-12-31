import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { Application, Page, Template } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime } from '../lib/format'
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Modal,
  Pagination,
  Select,
  SkeletonRows,
  StatusBadge,
  Textarea,
  TextInput,
  useToast,
} from '../components/ui'
import { Icon } from '../components/icons'
import { DateInput } from '../components/DateInput'
import { TestBadge } from '../components/TestBadge'
import { Tooltip } from '../components/Tooltip'
import { validateApplicationTitle, validateRemark } from '../lib/validate'

export default function MyApplicationsPage() {
  const { me, currentWorkspaceId: wsId } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const [status, setStatus] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [page, setPage] = useState(1)

  const [detail, setDetail] = useState<Application | null>(null)
  const [editing, setEditing] = useState<Application | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editRemark, setEditRemark] = useState('')
  const [editError, setEditError] = useState('')

  const [cancelTarget, setCancelTarget] = useState<Application | null>(null)
  const [voidTarget, setVoidTarget] = useState<Application | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')

  useEffect(() => {
    setPage(1)
  }, [wsId])

  const qs = new URLSearchParams()
  qs.set('page', String(page))
  qs.set('pageSize', '20')
  if (me) qs.set('applicantId', String(me.id))
  if (status) qs.set('status', status)
  if (templateId) qs.set('templateId', templateId)
  if (from) qs.set('from', from)
  if (to) qs.set('to', to)
  if (appliedKeyword) qs.set('keyword', appliedKeyword)

  const listQuery = useQuery({
    queryKey: ['applications', 'my', wsId, status, templateId, from, to, appliedKeyword, page],
    queryFn: () => api.get<Page<Application>>('/workspaces/' + wsId + '/applications?' + qs.toString()),
    enabled: wsId > 0,
  })
  const tplQuery = useQuery({
    queryKey: ['templates', wsId, 'all'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=all'),
    enabled: wsId > 0,
  })

  const items = listQuery.data?.items || []
  const total = listQuery.data?.total || 0

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['applications'] })
    qc.invalidateQueries({ queryKey: ['my-pending'] })
    qc.invalidateQueries({ queryKey: ['pool-stats'] })
  }

  const cancelMut = useMutation({
    mutationFn: (id: number) => api.post('/workspaces/' + wsId + '/applications/' + id + '/cancel', {}),
    onSuccess: () => {
      toast.success('申请已撤销，序号已回池')
      setCancelTarget(null)
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const editMut = useMutation({
    mutationFn: () => api.put('/workspaces/' + wsId + '/applications/' + editing?.id, { title: editTitle.trim(), remark: editRemark.trim() }),
    onSuccess: () => {
      toast.success('申请内容已更新')
      setEditing(null)
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const voidMut = useMutation({
    mutationFn: () => api.post('/workspaces/' + wsId + '/applications/' + voidTarget?.id + '/void', { reason: voidReason.trim() }),
    onSuccess: () => {
      toast.success('该文号已作废并回池')
      setVoidTarget(null)
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const statusOptions = [
    { value: '', label: '全部状态' },
    { value: 'pending', label: '待审核' },
    { value: 'approved', label: '已通过' },
    { value: 'rejected', label: '已驳回' },
    { value: 'cancelled', label: '已撤销' },
    { value: 'voided', label: '已作废' },
  ]
  const tplOptions = [{ value: '', label: '全部模板' }].concat(
    (tplQuery.data?.items || []).map((t) => ({ value: String(t.id), label: t.name }))
  )

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">我的申请</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>查看本人历史申请与审核结果；待审核申请可编辑或撤销回池。</p>
        </div>
        <Link to="/apply">
          <Button variant="primary" icon={<Icon name="plus" size={16} />}>
            申请新文号
          </Button>
        </Link>
      </div>

      <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }}>
        <div className="filter-grid filter-grid-6">
          <Select label="状态筛选" value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={statusOptions} />
          <Select label="模板筛选" value={templateId} onChange={(v) => { setTemplateId(v); setPage(1) }} options={tplOptions} />
          <DateInput label="申请开始日期" data-testid="my-from-date" value={from} onChange={(v) => { setFrom(v); setPage(1) }} />
          <DateInput label="申请截止日期" data-testid="my-to-date" value={to} onChange={(v) => { setTo(v); setPage(1) }} />
          <TextInput
            label="关键字"
            placeholder="标题 / 文号"
            prefixIcon={<Icon name="search" size={16} />}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setAppliedKeyword(keyword.trim()); setPage(1) } }}
          />
          <div className="filter-actions">
            <Button variant="primary" onClick={() => { setAppliedKeyword(keyword.trim()); setPage(1) }}>查询</Button>
            <Button variant="secondary" onClick={() => { setStatus(''); setTemplateId(''); setFrom(''); setTo(''); setKeyword(''); setAppliedKeyword(''); setPage(1) }}>重置</Button>
          </div>
        </div>
      </div>

      <div className="card card-pad-4" data-dense={items.length > 50 ? 'true' : 'false'}>
        <div className="table-shell">
          <div className="table-scroll">
            <table className="ui-table cols-9" data-testid="my-table">
              <thead>
                <tr>
                  <th>完整文号</th>
                  <th>模板</th>
                  <th>序号</th>
                  <th>发文标题</th>
                  <th>申请时间</th>
                  <th>审核人</th>
                  <th>审核意见</th>
                  <th>状态</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {listQuery.isLoading ? (
                  <SkeletonRows rows={6} cols={9} />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={9}>
                      <EmptyState
                        compact
                        title="暂无符合条件的申请记录"
                        description="调整筛选条件，或立即提交一条新的文号申请。"
                        action={<Link to="/apply"><Button variant="primary" size="sm">立即申请</Button></Link>}
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((app) => (
                    <tr key={app.id} data-app-id={app.id}>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--fg)', whiteSpace: 'nowrap' }}>{app.display}</div>
                        {app.isImported && <Badge kind="neutral">历史导入</Badge>}
                      </td>
                      <td>{app.template.name}</td>
                      <td><span className="text-mono-num">{app.number}</span></td>
                      <td style={{ maxWidth: 280 }}>
                        <Tooltip label={app.title} placement="bottom" delay={320}><div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.title}</div></Tooltip>
                        <TestBadge show={app.isTest} />
                        {app.remark && <div style={{ fontSize: 12, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>备注：{app.remark}</div>}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(app.appliedAt)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {app.reviewerName || <span style={{ color: 'var(--fg-muted)' }}>—</span>}
                      </td>
                      <td style={{ maxWidth: 200 }}>
                        {app.reviewComment ? (
                          <Tooltip label={app.reviewComment} placement="bottom" delay={320}><div style={{ fontSize: 12, color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.reviewComment}</div></Tooltip>
                        ) : (
                          <span style={{ color: 'var(--fg-muted)' }}>—</span>
                        )}
                      </td>
                      <td><StatusBadge status={app.status} /></td>
                      <td className="col-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDetail(app)}>详情</Button>
                        {app.status === 'pending' && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setEditing(app)
                                setEditTitle(app.title)
                                setEditRemark(app.remark || '')
                                setEditError('')
                              }}
                            >
                              编辑
                            </Button>
                            <Button size="sm" variant="danger-outline" onClick={() => setCancelTarget(app)} data-testid={'cancel-btn-' + app.id}>撤销</Button>
                          </>
                        )}
                        {app.status === 'approved' && me?.isSuperAdmin && (
                          <Button size="sm" variant="danger-outline" onClick={() => { setVoidTarget(app); setVoidReason(''); setVoidError('') }}>作废</Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <Pagination page={page} pageSize={20} total={total} onChange={setPage} />
      </div>

      {/* Detail modal */}
      <Modal open={!!detail} title={'申请详情 #' + (detail?.id || '')} onClose={() => setDetail(null)} footer={<Button variant="secondary" onClick={() => setDetail(null)}>关闭</Button>}>
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-3)', fontSize: 13 }}>
            <div style={{ textAlign: 'center', padding: 'var(--s-4)', background: 'var(--table-bg)', borderRadius: 'var(--r-lg)', border: '1px solid var(--line)' }}>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--primary)' }}>{detail.display}</div>
              <div style={{ marginTop: 'var(--s-2)' }}><StatusBadge status={detail.status} /></div>
            </div>
            <div><strong>模板：</strong>{detail.template.name}（序号 {detail.number}）</div>
            <div><strong>标题：</strong>{detail.title}</div>
            <div><strong>备注：</strong>{detail.remark || '—'}</div>
            <div><strong>申请人：</strong>{detail.applicantName} · 申请时间 {formatDateTime(detail.appliedAt)}</div>
            <div><strong>审核信息：</strong>{detail.reviewerName ? detail.reviewerName + ' 于 ' + formatDateTime(detail.reviewedAt) + ' 审核' : '尚未审核'}</div>
            {detail.reviewComment && <div><strong>审核意见：</strong>{detail.reviewComment}</div>}
            {detail.voidReason && <Alert tone="danger" title="作废原因">{detail.voidReason}</Alert>}
            {detail.isImported && <Alert tone="info">该文号由历史导入补录生成，不是在线新取号。</Alert>}
          </div>
        )}
      </Modal>

      {/* Edit modal */}
      <Modal
        open={!!editing}
        title="编辑待审核申请"
        onClose={() => setEditing(null)}
        preventClose={editMut.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)} disabled={editMut.isPending}>取消</Button>
            <Button
              variant="primary"
              loading={editMut.isPending}
              onClick={() => {
                const te = validateApplicationTitle(editTitle)
                const re = validateRemark(editRemark)
                if (te || re) {
                  setEditError(te || re || '')
                  return
                }
                setEditError('')
                editMut.mutate()
              }}
            >
              保存修改
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
          {editError && <Alert tone="danger">{editError}</Alert>}
          <TextInput label="发文标题" required value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
          <Textarea label="备注" value={editRemark} onChange={(e) => setEditRemark(e.target.value)} />
        </div>
      </Modal>

      {/* Cancel confirm */}
      <ConfirmDialog
        open={!!cancelTarget}
        title="确认撤销该申请？"
        message={cancelTarget ? '文号 ' + cancelTarget.display + ' 撤销后该文号将回池，可能被他人申请，且状态不可恢复为待审核。\n\n请确认是否继续撤销？' : ''}
        confirmText="确认撤销并回池"
        danger
        loading={cancelMut.isPending}
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => cancelTarget && cancelMut.mutate(cancelTarget.id)}
      />

      {/* Void modal (super admin, approved -> voided) */}
      <Modal
        open={!!voidTarget}
        title="作废已通过文号"
        onClose={() => setVoidTarget(null)}
        preventClose={voidMut.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidTarget(null)} disabled={voidMut.isPending}>取消</Button>
            <Button
              variant="danger"
              loading={voidMut.isPending}
              onClick={() => {
                if (!voidReason.trim()) {
                  setVoidError('请填写作废理由（必填）')
                  return
                }
                voidMut.mutate()
              }}
            >
              确认作废并回池
            </Button>
          </>
        }
      >
        <Alert tone="warning" title="作废后果说明">作废后该文号立即回池，可能被后续申请再次分配，操作将记入审计日志且不可撤销。</Alert>
        <div style={{ marginTop: 'var(--s-4)' }}>
          <Textarea label="作废理由（必填）" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} error={voidError} placeholder="请说明作废原因" />
        </div>
      </Modal>
    </div>
  )
}
