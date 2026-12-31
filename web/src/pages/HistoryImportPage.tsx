import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadFile } from '../lib/api'
import type { HistoryImportCommitResult, HistoryImportPreview, Template } from '../lib/types'
import { useAuth } from '../lib/auth'
import { formatDateTime } from '../lib/format'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  ProgressBar,
  Select,
  SkeletonRows,
  Switch,
  useToast,
} from '../components/ui'
import { GuardWorkspaceAdmin, NoWorkspaceGuard } from '../components/Layout'
import { Icon } from '../components/icons'

export default function HistoryImportPage() {
  return (
    <NoWorkspaceGuard>
      <GuardWorkspaceAdmin>
        <HistoryImportInner />
      </GuardWorkspaceAdmin>
    </NoWorkspaceGuard>
  )
}

function HistoryImportInner() {
  const { currentWorkspaceId: wsId, currentWorkspace } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const [templateId, setTemplateId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<HistoryImportPreview | null>(null)
  const [commitResult, setCommitResult] = useState<HistoryImportCommitResult | null>(null)
  const [allOrNothing, setAllOrNothing] = useState(true) // §3.6.1 default ON
  const [rowFilter, setRowFilter] = useState('all')
  const [reportPage, setReportPage] = useState(1)
  const [errBanner, setErrBanner] = useState('')
  const [elapsedSec, setElapsedSec] = useState(0)
  const [reportLoading, setReportLoading] = useState(false)

  const tplQuery = useQuery({
    queryKey: ['templates', wsId, 'active'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=active'),
    enabled: wsId > 0,
  })
  const activeTemplates = tplQuery.data?.items || []
  const selectedTpl = activeTemplates.filter((t) => String(t.id) === templateId)[0] || null

  useEffect(() => {
    setTemplateId('')
    setFile(null)
    setPreview(null)
    setCommitResult(null)
  }, [wsId])

  useEffect(() => {
    if (activeTemplates.length > 0 && !templateId) {
      setTemplateId(String(activeTemplates[0].id))
    }
  }, [activeTemplates, templateId])

  // Elapsed timer for long-running tasks (§7.7 progress + duration feedback)
  const previewMut = useMutation({
    mutationFn: ({ tplId, f }: { tplId: string; f: File }) =>
      api.upload<HistoryImportPreview>('/workspaces/' + wsId + '/imports/history/preview?templateId=' + encodeURIComponent(tplId), f),
    onMutate: () => {
      setElapsedSec(0)
    },
    onSuccess: (res) => {
      setPreview(res)
      setCommitResult(null)
      setReportPage(1)
      setRowFilter('all')
      toast.success('预校验完成：共 ' + res.totalRows + ' 行，通过 ' + res.passCount + ' 行')
    },
    onError: (err) => {
      toast.error(err)
    },
  })

  const commitMut = useMutation({
    mutationFn: () =>
      api.post<HistoryImportCommitResult>(
        '/workspaces/' + wsId + '/imports/history/commit?templateId=' + encodeURIComponent(templateId),
        { previewToken: preview?.previewToken, templateId: Number(templateId), allOrNothing },
        { timeoutMs: 120000 }
      ),
    onMutate: () => {
      setElapsedSec(0)
    },
    onSuccess: (res) => {
      setCommitResult(res)
      qc.invalidateQueries({ queryKey: ['pool-stats'] })
      qc.invalidateQueries({ queryKey: ['applications'] })
      qc.invalidateQueries({ queryKey: ['templates'] })
      toast.success('历史导入完成：入库 ' + res.importedCount + ' 条')
    },
    onError: (err) => toast.error(err),
  })

  const busy = previewMut.isPending || commitMut.isPending
  useEffect(() => {
    if (!busy) return
    const started = Date.now()
    setElapsedSec(0)
    const t = setInterval(() => setElapsedSec(Math.floor((Date.now() - started) / 1000)), 500)
    return () => clearInterval(t)
  }, [busy])

  const handleDownloadTemplate = async () => {
    if (!templateId) {
      toast.toast('warning', '请先选择目标模板')
      return
    }
    setErrBanner('')
    try {
      await downloadFile('/workspaces/' + wsId + '/imports/history/template?templateId=' + encodeURIComponent(templateId), '历史文号导入模板.xlsx')
      toast.success('模板文件已开始下载')
    } catch (err) {
      setErrBanner(err instanceof Error ? err.message : '下载失败')
    }
  }

  const handleDownloadReport = async () => {
    if (!preview) return
    setReportLoading(true)
    try {
      await downloadFile('/workspaces/' + wsId + '/imports/history/preview/report?previewToken=' + encodeURIComponent(preview.previewToken), '历史导入预校验报告.xlsx')
      toast.success('预校验报告已下载')
    } catch (err) {
      toast.error(err)
    } finally {
      setReportLoading(false)
    }
  }

  const filteredRows = preview
    ? preview.rows.filter((r) => rowFilter === 'all' || r.result === rowFilter)
    : []
  const pageSize = 50
  const maxPage = Math.max(1, Math.ceil(filteredRows.length / pageSize))
  const safeReportPage = Math.min(reportPage, maxPage)
  const pageRows = filteredRows.slice((safeReportPage - 1) * pageSize, safeReportPage * pageSize)

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">历史文号导入</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            当前工作区：{currentWorkspace?.name} · 目标模板由页面选定，Excel 内无需也不携带模板 ID。
          </p>
        </div>
        <Link to="/numbers">
          <Button variant="secondary">查看号池</Button>
        </Link>
      </div>

      {errBanner && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Alert tone="danger">{errBanner}</Alert>
        </div>
      )}

      {/* Step 1 */}
      <div className="card card-padded" style={{ marginBottom: 'var(--s-4)' }}>
        <h2 className="section-title">第 1 步 · 选择目标模板并下载专属导入文件</h2>
        {activeTemplates.length === 0 && !tplQuery.isLoading ? (
          <EmptyState
            compact
            title="当前工作区没有启用中的模板"
            description="历史导入仅支持写入启用中的模板；若模板已归档，请先前往模板管理取消归档。"
            action={<Link to="/templates"><Button variant="primary" size="sm">前往模板管理</Button></Link>}
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 340px) minmax(0, 1fr) auto', gap: 'var(--s-4)', alignItems: 'start' }}>
            <Select
              label="目标模板（仅启用中）"
              value={templateId}
              onChange={(v) => {
                setTemplateId(v)
                setPreview(null)
                setCommitResult(null)
                setFile(null)
              }}
              options={activeTemplates.map((t) => ({ value: String(t.id), label: t.name, hint: t.sample }))}
              hint={selectedTpl ? '格式样例：' + selectedTpl.sample : undefined}
            />
            <div>
              <div className="field-label" style={{ visibility: 'hidden' }} aria-hidden="true">说明占位</div>
              <Alert tone="info">
                模板固定 7 列：序号、完整文号、发文标题、申请人名称、申请人账号、申请时间、批准时间。示例行（单元格带批注标识）会自动跳过并单独计数；完整文号必须与格式规则严格一致。
              </Alert>
            </div>
            <div className="inline-field-action">
              <Button variant="secondary" onClick={handleDownloadTemplate} disabled={!templateId} data-testid="download-history-template">
                <Icon name="download" size={16} /> 下载导入模板
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Step 2 upload */}
      <div className="card card-padded" style={{ marginBottom: 'var(--s-4)' }}>
        <h2 className="section-title">第 2 步 · 上传 Excel 并预校验</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', flexWrap: 'wrap' }}>
          <label
            className="btn btn-secondary"
            style={{ cursor: busy ? 'not-allowed' : 'pointer' }}
            data-testid="history-file-label"
          >
            <Icon name="upload" size={16} /> 选择 .xlsx 文件
            <input
              type="file"
              accept=".xlsx"
              data-testid="history-file-input"
              style={{ display: 'none' }}
              disabled={busy || !templateId}
              onChange={(e) => {
                const f = e.target.files && e.target.files[0]
                setFile(f || null)
                setPreview(null)
                setCommitResult(null)
                setErrBanner('')
              }}
            />
          </label>
          <span style={{ fontSize: 13, color: file ? 'var(--fg)' : 'var(--fg-muted)' }}>
            {file ? file.name + '（' + Math.ceil(file.size / 1024) + ' KB）' : '尚未选择文件'}
          </span>
          <Button
            variant="primary"
            loading={previewMut.isPending}
            disabled={!file || !templateId || busy}
            data-testid="history-preview-btn"
            onClick={() => {
              setErrBanner('')
              if (!file || !templateId) return
              if (!file.name.toLowerCase().endsWith('.xlsx')) {
                setErrBanner('仅支持 .xlsx 格式文件，请勿上传 .xls 或改名文件')
                return
              }
              previewMut.mutate({ tplId: templateId, f: file })
            }}
          >
            上传并预校验
          </Button>
        </div>
        {busy && (
          <div style={{ marginTop: 'var(--s-4)' }}>
            <ProgressBar indeterminate />
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 6 }}>
              正在处理任务，已耗时 {elapsedSec} 秒。处理期间请勿重复提交或关闭页面；大文件通常 3–15 秒内完成。
            </div>
          </div>
        )}
      </div>

      {/* Step 3 preview report + commit */}
      {preview && (
        <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }} data-testid="history-preview-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--s-3)', marginBottom: 'var(--s-4)' }}>
            <h2 className="section-title" style={{ margin: 0 }}>第 3 步 · 核对预校验报告并确认导入</h2>
            <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>目标模板：{preview.templateName} · 有效期至 {formatDateTime(preview.expiresAt)}</span>
          </div>

          <div className="stat-tile-grid" style={{ marginBottom: 'var(--s-4)' }}>
            {[
              { label: '总数据行', val: preview.totalRows, cls: 'var(--fg)' },
              { label: '校验通过', val: preview.passCount, cls: 'var(--success)' },
              { label: '警告（可导入）', val: preview.warningCount, cls: 'var(--warning)' },
              { label: '失败（永不导入）', val: preview.failCount, cls: 'var(--danger)' },
              { label: '跳过示例行', val: preview.skippedExamples, cls: 'var(--fg-muted)' },
              { label: '预计断档占位', val: preview.estimatedPlaceholderCount, cls: 'var(--primary)' },
            ].map((it, idx) => (
              <div key={idx} className="inner-surface" style={{ padding: 'var(--s-3)' }}>
                <div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{it.label}</div>
                <div className="text-mono-num" style={{ fontSize: 24, fontWeight: 700, color: it.cls }}>{it.val}</div>
              </div>
            ))}
          </div>

          {preview.estimatedPlaceholderCount > 0 && (
            <div style={{ marginBottom: 'var(--s-3)' }}>
              <Alert tone="info" title={'断档序号保护（' + preview.estimatedPlaceholderCount + ' 个断档号）'}>
                文件中的序号存在跳号。系统会对未出现在文件里的小于最大序号的断档号建立“只读占位”标记，在线申请绝不会发放这些历史断档号；后续可再通过历史导入补录认领这些占位号。新号游标将自动推进到 max(历史序号, 原游标)。
              </Alert>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--s-3)', marginBottom: 'var(--s-3)' }}>
            <div style={{ display: 'flex', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
              {[
                { k: 'all', label: '全部 (' + preview.rows.length + ')' },
                { k: 'pass', label: '通过 (' + preview.passCount + ')' },
                { k: 'warning', label: '警告 (' + preview.warningCount + ')' },
                { k: 'fail', label: '失败 (' + preview.failCount + ')' },
              ].map((f) => (
                <Button key={f.k} size="sm" variant={rowFilter === f.k ? 'primary' : 'secondary'} onClick={() => { setRowFilter(f.k); setReportPage(1) }}>
                  {f.label}
                </Button>
              ))}
            </div>
            <Button size="sm" variant="secondary" loading={reportLoading} onClick={handleDownloadReport} data-testid="download-history-report">
              <Icon name="download" size={16} /> 下载预校验报告
            </Button>
          </div>

          <div className="table-shell">
            <div className="table-scroll" style={{ maxHeight: 420 }}>
              <table className="ui-table cols-9" data-testid="history-preview-table">
                <thead>
                  <tr>
                    <th>Excel 行号</th>
                    <th>序号</th>
                    <th>完整文号</th>
                    <th>发文标题</th>
                    <th>申请人</th>
                    <th>申请时间</th>
                    <th>结果</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.length === 0 ? (
                    <tr><td colSpan={8}><EmptyState compact title="当前筛选条件下无记录" /></td></tr>
                  ) : (
                    pageRows.map((r) => (
                      <tr key={r.row} data-result={r.result}>
                        <td>{r.row}</td>
                        <td>{r.seq}</td>
                        <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{r.display}</td>
                        <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</td>
                        <td>{r.applicantName}<div style={{ fontSize: 11, color: 'var(--fg-muted)' }}>{r.applicantAccount}</div></td>
                        <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{r.appliedRaw || r.appliedAt}</td>
                        <td>
                          {r.result === 'pass' && <Badge kind="success">通过</Badge>}
                          {r.result === 'warning' && <Badge kind="warning">警告</Badge>}
                          {r.result === 'fail' && <Badge kind="danger">失败</Badge>}
                        </td>
                        <td style={{ maxWidth: 260, fontSize: 12, color: r.result === 'fail' ? 'var(--danger)' : 'var(--fg-muted)' }}>
                          {r.message || (r.errors && r.errors.join('；')) || '符合导入要求'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'var(--s-2)', fontSize: 12, color: 'var(--fg-muted)' }}>
            <span>显示第 {(safeReportPage - 1) * pageSize + (pageRows.length ? 1 : 0)}–{(safeReportPage - 1) * pageSize + pageRows.length} 条，共 {filteredRows.length} 条</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
              <Button size="sm" variant="secondary" disabled={safeReportPage <= 1} onClick={() => setReportPage(safeReportPage - 1)}>上一页</Button>
              <span className="text-mono-num" style={{ height: 32, display: 'inline-flex', alignItems: 'center', padding: '0 var(--s-2)' }}>{safeReportPage} / {maxPage}</span>
              <Button size="sm" variant="secondary" disabled={safeReportPage >= maxPage} onClick={() => setReportPage(safeReportPage + 1)}>下一页</Button>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--line)', marginTop: 'var(--s-4)', paddingTop: 'var(--s-4)' }}>
            <Switch
              checked={allOrNothing}
              onChange={setAllOrNothing}
              disabled={commitMut.isPending || !!commitResult}
              label="全部通过才导入（默认开启）"
            />
            <p style={{ fontSize: 12, color: 'var(--fg-muted)', margin: 'var(--s-2) 0 var(--s-4)' }}>
              预校验已标记“失败”的行在任何模式下都不会入库。开启本开关时，若预校验后库内序号被他人抢先占用导致提交期冲突，系统将整单回滚（返回 409）；关闭后则跳过冲突行、仅入库其余合法行。
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                loading={commitMut.isPending}
                disabled={busy || !!commitResult || preview.validCount === 0}
                onClick={() => {
                  toast.toast('info', '开始导入，请勿重复点击提交按钮')
                  commitMut.mutate()
                }}
                data-testid="history-commit-btn"
              >
                {commitResult ? '本次预校验已提交（防重复导入已锁定）' : '确认导入（可导入 ' + preview.validCount + ' 行）'}
              </Button>
              {commitResult && (
                <Button variant="secondary" onClick={() => { setPreview(null); setFile(null); setCommitResult(null); setErrBanner('') }}>
                  开始下一批导入
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {commitResult && (
        <div className="card card-padded" data-testid="history-commit-result">
          <h2 className="section-title">
            导入完成 {commitResult.replayed && <Badge kind="primary">幂等回放（未重复执行）</Badge>}
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--s-4)' }}>
            <div><div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>实际入库记录</div><div style={{ fontSize: 22, fontWeight: 700, color: 'var(--success)' }}>{commitResult.importedCount} 条</div></div>
            <div><div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>断档占位补齐</div><div style={{ fontSize: 22, fontWeight: 700, color: 'var(--primary)' }}>{commitResult.placeholderCount} 个</div></div>
            <div><div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>号池游标变化</div><div style={{ fontSize: 22, fontWeight: 700 }}>{commitResult.cursorBefore} → {commitResult.cursorAfter}</div></div>
            <div><div style={{ fontSize: 12, color: 'var(--fg-muted)' }}>耗时</div><div style={{ fontSize: 22, fontWeight: 700 }}>{commitResult.elapsedMs} ms</div></div>
          </div>
          {commitResult.failures && commitResult.failures.length > 0 && (
            <div style={{ marginTop: 'var(--s-4)' }}>
              <Alert tone="warning" title={'提交期跳过/未入库 ' + (commitResult.skippedCount + commitResult.failedCount) + ' 行'}>
                <ul style={{ margin: 'var(--s-1) 0 0', paddingLeft: 'var(--s-5)' }}>
                  {commitResult.failures.slice(0, 10).map((f, i) => (
                    <li key={i}>第 {f.row} 行（序号 {f.seq}）：{f.reason}</li>
                  ))}
                </ul>
              </Alert>
            </div>
          )}
          <div style={{ marginTop: 'var(--s-4)', display: 'flex', gap: 'var(--s-3)' }}>
            <Link to="/apply"><Button variant="primary">去申请文号验证</Button></Link>
            <Link to="/numbers"><Button variant="secondary">查看号池游标</Button></Link>
          </div>
        </div>
      )}
      {previewMut.isPending && (
        <div className="card card-padded"><div className="table-shell"><div className="table-scroll"><table className="ui-table cols-9"><tbody><SkeletonRows rows={3} cols={9} /></tbody></table></div></div></div>
      )}
    </div>
  )
}
