import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { Application, BatchReviewResult, Page, Template } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime } from '../lib/format'
import { runeLen as runeLenSafe } from '../lib/validate'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Modal,
  Pagination,
  Select,
  SkeletonRows,
  StatusBadge,
  Tabs,
  Textarea,
  TextInput,
  useToast,
} from '../components/ui'
import { NoWorkspaceGuard } from '../components/Layout'
import { TestBadge } from '../components/TestBadge'
import { Tooltip } from '../components/Tooltip'

export default function ReviewPage() {
  return (
    <NoWorkspaceGuard>
      <ReviewInner />
    </NoWorkspaceGuard>
  )
}

function ReviewInner() {
  const { me, currentWorkspaceId: wsId } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const [tab, setTab] = useState('pending')
  const [templateId, setTemplateId] = useState('')
  const [applicantKw, setApplicantKw] = useState('')
  const [applicantInput, setApplicantInput] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number[]>([])

  const [reviewModal, setReviewModal] = useState<{ action: 'approve' | 'reject'; ids: number[]; title: string } | null>(null)
  const [comment, setComment] = useState('')
  const [commentErr, setCommentErr] = useState('')
  const [batchResult, setBatchResult] = useState<BatchReviewResult | null>(null)
  const [detail, setDetail] = useState<Application | null>(null)
  const [voidTarget, setVoidTarget] = useState<Application | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidErr, setVoidErr] = useState('')

  const qs = new URLSearchParams()
  qs.set('page', String(page))
  qs.set('pageSize', '20')
  if (tab !== 'all') qs.set('status', tab)
  if (templateId) qs.set('templateId', templateId)
  if (applicantKw) qs.set('applicantKw', applicantKw)

  const listQuery = useQuery({
    queryKey: ['applications', 'review', wsId, tab, templateId, applicantKw, page],
    queryFn: () => api.get<Page<Application>>('/workspaces/' + wsId + '/applications?' + qs.toString()),
    enabled: wsId > 0,
  })
  const tplQuery = useQuery({
    queryKey: ['templates', wsId, 'all'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=all'),
    enabled: wsId > 0,
  })
  const pendingCountQuery = useQuery({
    queryKey: ['review-pending-count', wsId],
    queryFn: () => api.get<Page<Application>>('/workspaces/' + wsId + '/applications?status=pending&pageSize=1'),
    enabled: wsId > 0,
  })

  const items = listQuery.data?.items || []
  const pendingItems = items.filter((a) => a.status === 'pending')
  const allChecked = pendingItems.length > 0 && pendingItems.every((a) => selected.indexOf(a.id) !== -1)

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['applications'] })
    qc.invalidateQueries({ queryKey: ['review-pending-count'] })
    qc.invalidateQueries({ queryKey: ['my-pending'] })
    qc.invalidateQueries({ queryKey: ['pool-stats'] })
  }

  const singleMut = useMutation({
    mutationFn: ({ id, action, note }: { id: number; action: 'approve' | 'reject'; note: string }) =>
      api.post<Application>('/workspaces/' + wsId + '/applications/' + id + '/' + action, { comment: note, reason: note }),
    onSuccess: (_res, vars) => {
      toast.success(vars.action === 'approve' ? '已通过该文号申请' : '已驳回该文号申请，序号已回池')
      setReviewModal(null)
      setSelected([])
      invalidate()
    },
    onError: (err) => {
      toast.error(err)
      setReviewModal(null)
      invalidate()
    },
  })

  const batchMut = useMutation({
    mutationFn: ({ ids, action, note }: { ids: number[]; action: 'approve' | 'reject'; note: string }) =>
      api.post<BatchReviewResult>('/workspaces/' + wsId + '/applications/batch-review', { ids, action, comment: note }),
    onSuccess: (res) => {
      setReviewModal(null)
      setSelected([])
      invalidate()
      if (res.failed > 0) {
        setBatchResult(res)
      } else {
        toast.success('批量审核完成：成功 ' + res.succeeded + ' 条')
      }
    },
    onError: (err) => toast.error(err),
  })

  const voidMut = useMutation({
    mutationFn: () => api.post('/workspaces/' + wsId + '/applications/' + voidTarget?.id + '/void', { reason: voidReason.trim() }),
    onSuccess: () => {
      toast.success('文号已作废并回池')
      setVoidTarget(null)
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const submitReviewModal = () => {
    if (!reviewModal) return
    const c = comment.trim()
    if (reviewModal.action === 'reject') {
      if (!c) {
        setCommentErr('驳回意见不能为空（1–200 字）')
        return
      }
      if (runeLenSafe(c) > 200) {
        setCommentErr('驳回意见不能超过 200 字')
        return
      }
    } else if (runeLenSafe(c) > 200) {
      setCommentErr('审核意见不能超过 200 字')
      return
    }
    setCommentErr('')
    if (reviewModal.ids.length === 1) {
      singleMut.mutate({ id: reviewModal.ids[0], action: reviewModal.action, note: c })
    } else {
      batchMut.mutate({ ids: reviewModal.ids, action: reviewModal.action, note: c })
    }
  }

  const toggleOne = (id: number, v: boolean) => {
    setSelected((prev) => (v ? prev.concat(id) : prev.filter((x) => x !== id)))
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">审核管理</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            待审核 {pendingCountQuery.data?.total ?? 0} 条 · 支持单条审核与多选批量审核；驳回后序号自动回池。管理员可以审核自己提交的申请。
          </p>
        </div>
        <Tabs
          active={tab}
          onChange={(k) => { setTab(k); setPage(1); setSelected([]) }}
          items={[
            { key: 'pending', label: '待审核', count: pendingCountQuery.data?.total },
            { key: 'approved', label: '已通过' },
            { key: 'rejected', label: '已驳回' },
            { key: 'all', label: '全部' },
          ]}
        />
      </div>

      <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }}>
        <div className="filter-grid filter-grid-3">
          <Select
            label="文号模板"
            value={templateId}
            onChange={(v) => { setTemplateId(v); setPage(1); setSelected([]) }}
            options={[{ value: '', label: '全部模板' }].concat((tplQuery.data?.items || []).map((t) => ({ value: String(t.id), label: t.name })))}
          />
          <TextInput
            label="申请人"
            placeholder="按申请人姓名或账号搜索，回车查询"
            value={applicantInput}
            onChange={(e) => setApplicantInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { setApplicantKw(applicantInput.trim()); setPage(1) } }}
          />
          <div className="filter-actions">
            <Button variant="primary" onClick={() => { setApplicantKw(applicantInput.trim()); setPage(1) }}>查询</Button>
            <Button variant="secondary" onClick={() => { setTemplateId(''); setApplicantKw(''); setApplicantInput(''); setPage(1) }}>重置</Button>
          </div>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="card card-padded" style={{ marginBottom: 'var(--s-4)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--s-3)' }} data-testid="batch-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
            <Badge kind="primary">已选 {selected.length} 条待审申请</Badge>
            <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>部分失败不会回滚已成功的记录，可在结果明细中查看原因</span>
          </div>
          <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setComment('')
                setCommentErr('')
                setReviewModal({ action: 'approve', ids: selected.slice(), title: '批量通过 ' + selected.length + ' 条申请' })
              }}
              data-testid="batch-approve"
            >
              批量通过
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setComment('')
                setCommentErr('')
                setReviewModal({ action: 'reject', ids: selected.slice(), title: '批量驳回 ' + selected.length + ' 条申请' })
              }}
              data-testid="batch-reject"
            >
              批量驳回
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>取消选择</Button>
          </div>
        </div>
      )}

      <div className="card card-pad-4" data-dense={items.length > 50 ? 'true' : 'false'}>
        <div className="table-shell">
          <div className="table-scroll">
            <table className="ui-table cols-8 freeze-col-2" data-testid="review-table">
              <thead>
                <tr>
                  <th className="col-check" style={{ width: 44 }}>
                    <Checkbox
                      checked={allChecked}
                      indeterminate={selected.length > 0 && !allChecked}
                      onChange={(v) => setSelected(v ? pendingItems.map((a) => a.id) : [])}
                      label=""
                    />
                  </th>
                  <th>完整文号</th>
                  <th>发文标题</th>
                  <th>模板</th>
                  <th>申请人</th>
                  <th>申请时间</th>
                  <th>状态</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {listQuery.isLoading ? (
                  <SkeletonRows rows={6} cols={8} />
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState compact title="当前分类下暂无申请记录" description={tab === 'pending' ? '所有待审核申请均已处理完毕。' : '切换其他状态标签查看更多申请。'} />
                    </td>
                  </tr>
                ) : (
                  items.map((app) => {
                    const isSelf = !!me && app.applicantId === me.id
                    const checked = selected.indexOf(app.id) !== -1
                    return (
                      <tr key={app.id} data-review-row={app.id}>
                        <td className="col-check">
                          {app.status === 'pending' ? (
                            <Checkbox checked={checked} onChange={(v) => toggleOne(app.id, v)} label="" />
                          ) : (
                            <span style={{ color: 'var(--fg-muted)' }}>—</span>
                          )}
                        </td>
                        <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{app.display}</td>
                        <td style={{ maxWidth: 260 }}>
                          <Tooltip label={app.title} placement="bottom" delay={320}><div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.title}</div></Tooltip>
                          <TestBadge show={app.isTest} />
                        </td>
                        <td>{app.template.name}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {app.applicantName}
                          {isSelf && (
                            <span style={{ marginLeft: 6 }}>
                              <Badge kind="primary">自审</Badge>
                            </span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(app.appliedAt)}</td>
                        <td><StatusBadge status={app.status} /></td>
                        <td className="col-actions">
                          {app.status === 'pending' ? (
                            <>
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={() => { setComment('同意'); setCommentErr(''); setReviewModal({ action: 'approve', ids: [app.id], title: '审核通过 · ' + app.display }) }}
                              >
                                通过
                              </Button>
                              <Button
                                size="sm"
                                variant="danger-outline"
                                onClick={() => { setComment(''); setCommentErr(''); setReviewModal({ action: 'reject', ids: [app.id], title: '驳回申请 · ' + app.display }) }}
                              >
                                驳回
                              </Button>
                            </>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => setDetail(app)}>详情</Button>
                          )}
                          {app.status === 'approved' && me?.isSuperAdmin && (
                            <Button size="sm" variant="danger-outline" onClick={() => { setVoidTarget(app); setVoidReason(''); setVoidErr('') }}>作废</Button>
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
        <Pagination page={page} pageSize={20} total={listQuery.data?.total || 0} onChange={(p) => { setPage(p); setSelected([]) }} />
      </div>

      <Modal
        open={!!reviewModal}
        title={reviewModal?.title || ''}
        onClose={() => setReviewModal(null)}
        preventClose={singleMut.isPending || batchMut.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setReviewModal(null)}>取消</Button>
            <Button
              variant={reviewModal?.action === 'reject' ? 'danger' : 'primary'}
              loading={singleMut.isPending || batchMut.isPending}
              onClick={submitReviewModal}
              data-testid="submit-review-modal"
            >
              确认{reviewModal?.action === 'reject' ? '驳回' : '通过'}
            </Button>
          </>
        }
      >
        <Alert tone="info" className="" title={reviewModal?.action === 'reject' ? '驳回将释放序号回池' : '通过后文号正式生效'}>
          {reviewModal?.action === 'reject'
            ? '驳回后，被占用的序号将回到号池最小可用集合，可能被后续其他申请再次分配。'
            : '通过后该文号状态变为「已通过」；若你与申请人是同一人，审计日志将自动记录自审标记。'}
        </Alert>
        <div style={{ marginTop: 'var(--s-4)' }}>
          <Textarea
            label={reviewModal?.action === 'reject' ? '驳回意见（必填，1–200 字）' : '审核意见（选填）'}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            error={commentErr}
            placeholder={reviewModal?.action === 'reject' ? '请说明驳回原因，便于申请人修改后重新申请' : '可填写审核备注，例如：同意'}
            rows={3}
            data-testid="review-comment"
          />
        </div>
      </Modal>

      {/* Partial-failure result modal */}
      <Modal
        open={!!batchResult}
        title="批量审核部分未成功"
        onClose={() => setBatchResult(null)}
        footer={<Button variant="primary" onClick={() => setBatchResult(null)}>知道了</Button>}
      >
        {batchResult && (
          <>
            <Alert tone="warning">成功 {batchResult.succeeded} 条，失败 {batchResult.failed} 条。以下失败项未被修改，原因如下：</Alert>
            <div className="table-shell" style={{ marginTop: 'var(--s-3)' }}>
              <div className="table-scroll">
                <table className="ui-table cols-2">
                  <thead><tr><th>申请 ID</th><th>原因</th></tr></thead>
                  <tbody>
                    {batchResult.results.filter((r) => !r.ok).map((r) => (
                      <tr key={r.id}><td>#{r.id}</td><td>{r.message}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </Modal>

      <Modal open={!!detail} title={'申请详情 #' + (detail?.id || '')} onClose={() => setDetail(null)} footer={<Button variant="secondary" onClick={() => setDetail(null)}>关闭</Button>}>
        {detail && (
          <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 'var(--s-2)' }}>
            <div><strong>文号：</strong>{detail.display}</div>
            <div><strong>标题：</strong>{detail.title}</div>
            <div><strong>申请人：</strong>{detail.applicantName}</div>
            <div><strong>申请时间：</strong>{formatDateTime(detail.appliedAt)}</div>
            <div><strong>审核人：</strong>{detail.reviewerName || '—'} {detail.reviewedAt ? formatDateTime(detail.reviewedAt) : ''}</div>
            <div><strong>审核意见：</strong>{detail.reviewComment || '—'}</div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!voidTarget}
        title="作废已通过文号"
        onClose={() => setVoidTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setVoidTarget(null)}>取消</Button>
            <Button
              variant="danger"
              loading={voidMut.isPending}
              onClick={() => {
                if (!voidReason.trim()) return setVoidErr('请填写作废理由（必填）')
                voidMut.mutate()
              }}
            >
              确认作废
            </Button>
          </>
        }
      >
        <Alert tone="danger">作废后该文号立即回池，可能被他人重新申请。此操作仅限超级管理员。</Alert>
        <div style={{ marginTop: 'var(--s-3)' }}>
          <Textarea label="作废理由（必填）" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} error={voidErr} />
        </div>
      </Modal>
    </div>
  )
}
