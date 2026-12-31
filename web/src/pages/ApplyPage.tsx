import React, { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, copyText } from '../lib/api'
import type { Application, Page, Template } from '../lib/types'
import { useAuth } from '../lib/auth'
import { renderPreviewString } from '../lib/blocks'
import { submitWithIdempotency, ConfirmUncertainError } from '../lib/idempotency'
import { uuidV4 } from '../lib/uuid'
import { validateApplicationTitle, validateRemark } from '../lib/validate'
import { Alert, Badge, Button, ConfirmDialog, EmptyState, SkeletonCards, Textarea, TextInput, useToast } from '../components/ui'
import { Icon } from '../components/icons'
import { formatDateTime } from '../lib/format'

type Phase = 'editing' | 'submitting' | 'confirming' | 'result'

export default function ApplyPage() {
  const { currentWorkspace, currentWorkspaceId, isAdmin } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()
  const navigate = useNavigate()

  const [templateId, setTemplateId] = useState<number>(0)
  const [title, setTitle] = useState('')
  const [remark, setRemark] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [phase, setPhase] = useState<Phase>('editing')
  const [result, setResult] = useState<Application | null>(null)
  const [errorBanner, setErrorBanner] = useState('')
  const [confirmState, setConfirmState] = useState({ attempt: 0, maxAttempts: 2 })
  const [confirmDuplicateOpen, setConfirmDuplicateOpen] = useState(false)

  // Synchronous ref latch prevents double-click before React re-renders `disabled`.
  const submittingRef = useRef(false)
  // Cooldown guard: prevents rapid second click on "提交申请" from landing on result-card buttons right below it.
  const resultShownAtRef = useRef(0)
  // Stable Idempotency-Key per draft — regenerated ONLY after a confirmed result starts a fresh draft.
  const idemKeyRef = useRef<string>(uuidV4())
  const titleRef = useRef<HTMLInputElement>(null)
  const remarkRef = useRef<HTMLTextAreaElement>(null)

  const wsId = currentWorkspaceId
  const templatesQuery = useQuery({
    queryKey: ['templates', wsId, 'active'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=active'),
    enabled: wsId > 0,
  })
  const activeTemplates = templatesQuery.data?.items || []

  const myPendingQuery = useQuery({
    queryKey: ['my-pending', wsId, 'for-apply'],
    queryFn: () => api.get<Page<Application>>('/workspaces/' + wsId + '/applications?status=pending&pageSize=50'),
    enabled: wsId > 0,
  })
  const myPendingItems = myPendingQuery.data?.items || []
  const pendingSameTplCount = templateId ? myPendingItems.filter((a) => a.templateId === templateId).length : 0

  useEffect(() => {
    if (activeTemplates.length > 0 && !activeTemplates.some((t) => t.id === templateId)) {
      setTemplateId(activeTemplates[0].id)
    }
  }, [activeTemplates, templateId])

  // Reset draft state when switching workspaces to avoid cross-workspace leakage.
  useEffect(() => {
    if (phase !== 'submitting' && phase !== 'confirming') {
      setTemplateId(0)
      setTitle('')
      setRemark('')
      setResult(null)
      setPhase('editing')
      idemKeyRef.current = uuidV4()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId])

  const selectedTpl = activeTemplates.filter((t) => t.id === templateId)[0] || null
  const previewPlaceholder = selectedTpl
    ? renderPreviewString(selectedTpl.blocks, selectedTpl.padWidth > 0 ? '0'.repeat(selectedTpl.padWidth) : '?')
    : ''

  const executeSubmit = async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    setErrorBanner('')
    setPhase('submitting')
    const frozenKey = idemKeyRef.current
    try {
      const app = await submitWithIdempotency<Application>({
        key: frozenKey,
        timeoutMs: 15000,
        confirmTimeoutMs: 20000,
        maxConfirmAttempts: 2,
        onConfirming: ({ attempt, maxAttempts }) => {
          setPhase('confirming')
          setConfirmState({ attempt, maxAttempts })
        },
        request: (key, signal) =>
          api.post<Application>(
            '/workspaces/' + wsId + '/applications',
            { templateId, title: title.trim(), remark: remark.trim() },
            { headers: { 'Idempotency-Key': key }, timeoutMs: 16000, signal }
          ),
      })
      setResult(app)
      resultShownAtRef.current = Date.now()
      setPhase('result')
      if (app.replayed) {
        toast.toast('info', '已确认此前提交成功的申请（同一幂等键，未重复取号）')
      } else {
        toast.success('文号申请已提交，序号已为你保留')
      }
      qc.invalidateQueries({ queryKey: ['applications'] })
      qc.invalidateQueries({ queryKey: ['my-pending'] })
      qc.invalidateQueries({ queryKey: ['pool-stats'] })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setPhase('editing')
        return
      }
      if (err instanceof ConfirmUncertainError) {
        setErrorBanner('')
        setPhase('confirming')
        setConfirmState((s) => ({ ...s, attempt: 0 }))
        return
      }
      setPhase('editing')
      if (err instanceof ApiError) {
        setErrorBanner(err.message) // show backend Chinese message verbatim
      } else {
        setErrorBanner('网络异常，请稍后重试')
      }
    } finally {
      submittingRef.current = false
    }
  }

  const handleSubmitClick = (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (submittingRef.current) return
    setErrorBanner('')
    const errs: Record<string, string> = {}
    if (!templateId) errs.template = '请选择文号模板'
    const tErr = validateApplicationTitle(title)
    if (tErr) errs.title = tErr
    const rErr = validateRemark(remark)
    if (rErr) errs.remark = rErr
    setErrors(errs)
    if (errs.template) return
    if (errs.title) return titleRef.current?.focus()
    if (errs.remark) return remarkRef.current?.focus()

    if (currentWorkspace?.status !== 'active') {
      setErrorBanner('工作区已停用，不可新建申请')
      return
    }
    // Q1: multiple pending applications allowed; when user already has pending on this template, confirm once.
    if (pendingSameTplCount > 0) {
      setConfirmDuplicateOpen(true)
      return
    }
    executeSubmit()
  }

  if (wsId === 0) {
    return (
      <div className="card card-padded">
        <EmptyState
          title="尚未加入任何工作区"
          description={isAdmin ? '请先在「工作区管理」中创建工作区并选择模板。' : '请联系超级管理员将你加入相应的工作区后再申请文号。'}
        />
      </div>
    )
  }

  // ---- Full-page result card (§7.7: 大号文号 + 复制按钮) ----
  if (phase === 'result' && result) {
    return (
      <div style={{ maxWidth: 760, margin: 'var(--s-6) auto' }} data-testid="apply-result">
        <div className="card card-padded" style={{ textAlign: 'center' }}>
          <div style={{ display: 'inline-flex', width: 56, height: 56, borderRadius: 9999, background: 'var(--badge-success-bg)', color: 'var(--badge-success-fg)', alignItems: 'center', justifyContent: 'center', marginBottom: 'var(--s-4)' }}>
            <Icon name="check" size={24} />
          </div>
          <h1 className="page-title">{result.replayed ? '申请已确认（幂等回放）' : '申请成功'}</h1>
          <p style={{ color: 'var(--fg-muted)', marginTop: 'var(--s-2)', marginBottom: 'var(--s-6)' }}>
            文号已分配并为你保留，审核通过后即可正式发文使用。
          </p>

          <div
            style={{
              padding: 'var(--s-8) var(--s-6)',
              borderRadius: 'var(--r-card-inner)',
              background: 'var(--table-bg)',
              border: '1px solid var(--line-strong)',
              marginBottom: 'var(--s-6)',
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginBottom: 'var(--s-2)' }}>完整文号</div>
            <div data-testid="allocated-number" className="text-mono-num" style={{ fontSize: 36, fontWeight: 700, letterSpacing: 1, color: 'var(--primary)', lineHeight: 1.3 }}>
              {result.display}
            </div>
            <div style={{ marginTop: 'var(--s-4)', display: 'flex', justifyContent: 'center', gap: 'var(--s-3)' }}>
              <Button
                variant="primary"
                onClick={async () => {
                  const ok = await copyText(result.display)
                  if (ok) toast.success('完整文号已复制到剪贴板')
                  else toast.toast('warning', '复制失败，请手动选中复制：' + result.display)
                }}
              >
                <Icon name="copy" size={16} /> 复制完整文号
              </Button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 'var(--s-4)', textAlign: 'left', fontSize: 13, background: 'var(--table-bg)', borderRadius: 'var(--r-lg)', padding: 'var(--s-4)' }}>
            <div>
              <span style={{ color: 'var(--fg-muted)' }}>发文标题：</span>
              {result.title}
            </div>
            <div>
              <span style={{ color: 'var(--fg-muted)' }}>文号模板：</span>
              {result.template.name}
            </div>
            <div>
              <span style={{ color: 'var(--fg-muted)' }}>分配序号：</span>
              <span className="text-mono-num">{result.number}</span>
            </div>
            <div>
              <span style={{ color: 'var(--fg-muted)' }}>申请时间：</span>
              {formatDateTime(result.appliedAt)}
            </div>
            {result.remark && (
              <div style={{ gridColumn: 'span 2' }}>
                <span style={{ color: 'var(--fg-muted)' }}>备注：</span>
                {result.remark}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'center', gap: 'var(--s-3)', marginTop: 'var(--s-6)' }}>
            <Button variant="primary" onClick={() => { if (Date.now() - resultShownAtRef.current < 500) return; navigate('/my') }}>
              查看我的申请
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (Date.now() - resultShownAtRef.current < 500) return // ignore stray double-click landing on result card
                idemKeyRef.current = uuidV4() // fresh key ONLY for a brand-new user draft
                setTitle('')
                setRemark('')
                setResult(null)
                setPhase('editing')
              }}
            >
              再申请一单
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">申请文号</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            当前工作区：<strong style={{ color: 'var(--fg)' }}>{currentWorkspace?.name}</strong> · 规则：先取回池最小可用号，无回池号时取新号
          </p>
        </div>
        <Link to="/my">
          <Button variant="secondary">我的申请</Button>
        </Link>
      </div>

      {currentWorkspace?.status !== 'active' && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Alert tone="warning" title="当前工作区已停用">该工作区已停止新建申请，已有申请仍可查看，请联系超级管理员恢复工作区状态。</Alert>
        </div>
      )}

      {phase === 'confirming' && (
        <div style={{ marginBottom: 'var(--s-4)' }} data-testid="confirming-banner">
          <Alert tone="warning" title="提交结果未知，正在确认…">
            <div>
              {confirmState.attempt > 0
                ? '正在使用同一幂等标识（Idempotency-Key）向服务器确认本次申请结果（第 ' + confirmState.attempt + '/' + confirmState.maxAttempts + ' 次确认），不会生成新单或新号。请勿刷新或重新填写。'
                : '网络长时间未响应，自动确认暂未成功。本次申请仍使用原幂等标识，可直接点击下方“再次确认结果”（不会新建申请），或前往「我的申请」查看。'}
            </div>
            {confirmState.attempt === 0 && (
              <div style={{ marginTop: 'var(--s-3)', display: 'flex', gap: 'var(--s-2)' }}>
                <Button variant="primary" size="sm" onClick={executeSubmit}>
                  再次确认结果
                </Button>
                <Button variant="secondary" size="sm" onClick={() => navigate('/my')}>
                  前往我的申请查看
                </Button>
              </div>
            )}
          </Alert>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(320px, 1fr)', gap: 'var(--s-6)', alignItems: 'start' }}>
        <div className="card card-padded">
          <h2 className="section-title">1. 选择文号模板</h2>
          {templatesQuery.isLoading && <SkeletonCards count={4} />}
          {!templatesQuery.isLoading && activeTemplates.length === 0 && (
            <EmptyState
              title="当前工作区暂无启用的文号模板"
              description={isAdmin ? '你可以前往模板管理新建模板，或取消归档已有模板。' : '请联系工作区管理员创建并启用文号模板。'}
              action={
                isAdmin ? (
                  <Button variant="primary" onClick={() => navigate('/templates')}>
                    去管理模板
                  </Button>
                ) : undefined
              }
            />
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 'var(--s-3)' }}>
            {activeTemplates.map((t) => {
              const active = t.id === templateId
              return (
                <button
                  key={t.id}
                  type="button"
                  data-template-card={t.id}
                  onClick={() => setTemplateId(t.id)}
                  disabled={phase === 'submitting' || phase === 'confirming'}
                  style={{
                    textAlign: 'left',
                    padding: 'var(--s-4)',
                    borderRadius: 'var(--r-lg)',
                    border: '1px solid ' + (active ? 'var(--primary)' : 'var(--line-strong)'),
                    boxShadow: active ? '0 0 0 1px var(--primary)' : 'none',
                    background: active ? 'var(--primary-soft)' : 'var(--input-bg)',
                    cursor: 'pointer',
                    color: 'var(--fg)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--s-2)' }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>{t.name}</span>
                    <span style={{ width: 16, height: 16, borderRadius: 9999, border: '2px solid var(--primary)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                      {active && <span style={{ width: 8, height: 8, borderRadius: 9999, background: 'var(--primary)' }} />}
                    </span>
                  </div>
                  <div className="text-mono-num" style={{ fontSize: 13, color: 'var(--primary)', marginBottom: 'var(--s-2)' }}>{t.sample}</div>
                  <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>
                    {t.padWidth > 0 ? '序号补零 ' + t.padWidth + ' 位' : '序号不补零'} · 上限 {t.maxNumber > 0 ? t.maxNumber : '不限'}
                  </div>
                </button>
              )
            })}
          </div>
          {errors.template && <div className="field-error">{errors.template}</div>}

          <div style={{ borderTop: '1px solid var(--line)', margin: 'var(--s-6) 0' }} />
          <h2 className="section-title">2. 填写发文信息</h2>
          <form onSubmit={handleSubmitClick} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
              <TextInput
                ref={titleRef}
                label="发文标题"
                required
                placeholder="请输入公文标题，例如：关于开展年度安全生产检查的通知"
                value={title}
                maxLength={240}
                disabled={phase === 'submitting' || phase === 'confirming'}
                onChange={(e) => {
                  setTitle(e.target.value)
                  if (errors.title) setErrors((p) => ({ ...p, title: '' }))
                }}
                error={errors.title}
                hint={title.length + ' / 200 字符'}
                data-testid="apply-title"
              />
              <Textarea
                ref={remarkRef}
                label="备注（选填）"
                rows={3}
                placeholder="补充说明用途、紧急程度或关联业务（不超过 500 字符）"
                value={remark}
                disabled={phase === 'submitting' || phase === 'confirming'}
                onChange={(e) => setRemark(e.target.value)}
                error={errors.remark}
                hint={remark.length + ' / 500 字符'}
                data-testid="apply-remark"
              />
            </div>

            {errorBanner && (
              <div style={{ marginTop: 'var(--s-4)' }} data-testid="apply-error">
                <Alert tone="danger">{errorBanner}</Alert>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'var(--s-6)', flexWrap: 'wrap', gap: 'var(--s-3)' }}>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>
                提交即占用序号；如不需要请及时撤销，让文号回池供他人使用。
              </div>
              <Button
                variant="primary"
                type="submit"
                loading={phase === 'submitting' || phase === 'confirming'}
                disabled={currentWorkspace?.status !== 'active' || !selectedTpl}
                data-testid="apply-submit"
                style={{ minWidth: 148 }}
              >
                {phase === 'submitting' ? '正在提交申请…' : phase === 'confirming' ? '正在确认结果…' : '提交申请'}
              </Button>
            </div>
          </form>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
          <div className="card card-padded">
            <h2 className="section-title">实时格式预览</h2>
            {selectedTpl ? (
              <>
                <div className="inner-surface" style={{ padding: 'var(--s-6)', borderColor: 'var(--line-strong)', textAlign: 'center' }}>
                  <div data-testid="apply-preview" className="text-mono-num" style={{ fontSize: 22, fontWeight: 700, color: 'var(--fg)', letterSpacing: 0.5, wordBreak: 'break-all' }}>
                    {previewPlaceholder}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-2)' }}>序号由系统实时分配（示例样式：{selectedTpl.sample}）</div>
                </div>
                <div style={{ marginTop: 'var(--s-4)', fontSize: 13, display: 'flex', flexDirection: 'column', gap: 'var(--s-2)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--fg-muted)' }}>模板名称</span>
                    <span>{selectedTpl.name}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--fg-muted)' }}>格式块数</span>
                    <span>{selectedTpl.blocks.length} 个</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--fg-muted)' }}>序号上限</span>
                    <span>{selectedTpl.maxNumber > 0 ? selectedTpl.maxNumber : '不限'}</span>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ fontSize: 13, color: 'var(--fg-muted)' }}>请选择模板查看文号预览格式。</div>
            )}
          </div>

          {myPendingItems.length > 0 && (
            <div className="card card-padded">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--s-2)' }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>待审核中的申请</span>
                <Badge kind="warning">{myPendingItems.length} 条</Badge>
              </div>
              <p style={{ fontSize: 12, color: 'var(--fg-muted)', margin: '0 0 var(--s-2)' }}>
                允许同一模板持有多条待审核申请；同一模板再次提交时会请求二次确认以防误触。
              </p>
              {myPendingItems.slice(0, 3).map((p) => (
                <div key={p.id} style={{ fontSize: 12, padding: 'var(--s-2) 0', borderTop: '1px solid var(--line)', display: 'flex', justifyContent: 'space-between', gap: 'var(--s-2)' }}>
                  <span style={{ color: 'var(--primary)', fontWeight: 600 }}>{p.display}</span>
                  <span style={{ color: 'var(--fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDuplicateOpen}
        title="确认再次申请该模板？"
        message={'你在模板「' + (selectedTpl?.name || '') + '」下已有 ' + pendingSameTplCount + ' 条待审核申请。\n同一模板允许多条待审核申请，本次将分配一个不同的新序号。确认继续提交吗？'}
        confirmText="确认提交申请"
        onCancel={() => setConfirmDuplicateOpen(false)}
        onConfirm={() => {
          setConfirmDuplicateOpen(false)
          executeSubmit()
        }}
      />
    </div>
  )
}
