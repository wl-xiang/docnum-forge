import { useState } from 'react'
import { api, downloadFile } from '../lib/api'
import type { Template } from '../lib/types'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../lib/auth'
import { Alert, Button, Checkbox, ProgressBar, Select, TextInput, useToast } from '../components/ui'
import { GuardWorkspaceAdmin, NoWorkspaceGuard } from '../components/Layout'
import { Icon } from '../components/icons'
import { DateInput } from '../components/DateInput'

export default function ExportPage() {
  return (
    <NoWorkspaceGuard>
      <GuardWorkspaceAdmin>
        <ExportInner />
      </GuardWorkspaceAdmin>
    </NoWorkspaceGuard>
  )
}

function ExportInner() {
  const { currentWorkspaceId: wsId, currentWorkspace } = useAuth()
  const toast = useToast()

  const tplQuery = useQuery({
    queryKey: ['templates', wsId, 'all'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=all'),
    enabled: wsId > 0,
  })

  const [selectedTpls, setSelectedTpls] = useState<number[]>([])
  const [statuses, setStatuses] = useState<string[]>([])
  const [applicantKw, setApplicantKw] = useState('')
  const [keyword, setKeyword] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [isImported, setIsImported] = useState('')
  const [loading, setLoading] = useState(false)
  const [resultInfo, setResultInfo] = useState<{ fileName: string; bytes: number; ms: number } | null>(null)

  const toggleArr = (arr: number[], v: number) => (arr.indexOf(v) === -1 ? arr.concat(v) : arr.filter((x) => x !== v))
  const toggleStrArr = (arr: string[], v: string) => (arr.indexOf(v) === -1 ? arr.concat(v) : arr.filter((x) => x !== v))

  const handleExport = async () => {
    if (from && to && from > to) {
      toast.toast('warning', '开始日期不能晚于结束日期')
      return
    }
    setLoading(true)
    setResultInfo(null)
    const started = Date.now()
    try {
      const qs = new URLSearchParams()
      if (selectedTpls.length > 0) qs.set('templateIds', selectedTpls.join(','))
      if (statuses.length > 0) qs.set('statuses', statuses.join(','))
      if (from) qs.set('from', from)
      if (to) qs.set('to', to)
      if (applicantKw.trim()) qs.set('applicantKw', applicantKw.trim())
      if (keyword.trim()) qs.set('keyword', keyword.trim())
      if (isImported) qs.set('isImported', isImported)
      const r = await downloadFile('/workspaces/' + wsId + '/exports/applications' + (qs.toString() ? '?' + qs.toString() : ''), '文号记录导出.xlsx', 120000)
      setResultInfo({ fileName: r.fileName, bytes: r.blobSize, ms: Date.now() - started })
      toast.success('导出成功：文件已下载，同时已保存至服务器 Data/exports/ 目录')
    } catch (err) {
      toast.error(err)
    } finally {
      setLoading(false)
    }
  }

  const statusChoices = [
    { v: 'pending', l: '待审核' },
    { v: 'approved', l: '已通过' },
    { v: 'rejected', l: '已驳回' },
    { v: 'cancelled', l: '已撤销' },
    { v: 'voided', l: '已作废' },
  ]

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">记录导出</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            当前工作区：{currentWorkspace?.name} · 流式生成 .xlsx 台账，导出操作自动写入审计日志。
          </p>
        </div>
      </div>

      <div className="card card-padded">
        <h2 className="section-title">筛选导出范围（不选任何条件默认导出全部）</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-5)' }}>
          <div>
            <div className="field-label">文号模板（可多选，不勾为全部）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 'var(--s-4)', rowGap: 'var(--s-2)', minHeight: 24 }}>
              {(tplQuery.data?.items || []).map((t) => (
                <Checkbox key={t.id} checked={selectedTpls.indexOf(t.id) !== -1} onChange={() => setSelectedTpls(toggleArr(selectedTpls, t.id))} label={t.name} />
              ))}
            </div>
          </div>

          <div>
            <div className="field-label">文号状态（可多选，不勾为全部）</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 'var(--s-4)', rowGap: 'var(--s-2)', minHeight: 24 }}>
              {statusChoices.map((s) => (
                <Checkbox key={s.v} checked={statuses.indexOf(s.v) !== -1} onChange={() => setStatuses(toggleStrArr(statuses, s.v))} label={s.l} />
              ))}
            </div>
          </div>

          <div className="filter-grid filter-grid-5">
            <DateInput label="申请开始日期" data-testid="export-from-date" value={from} onChange={(v) => setFrom(v)} />
            <DateInput label="申请结束日期" data-testid="export-to-date" value={to} onChange={(v) => setTo(v)} />
            <TextInput label="申请人（姓名/账号）" value={applicantKw} onChange={(e) => setApplicantKw(e.target.value)} placeholder="模糊匹配" />
            <TextInput label="标题/文号关键字" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="模糊匹配" />
            <Select
              label="数据来源"
              value={isImported}
              onChange={setIsImported}
              options={[
                { value: '', label: '全部来源' },
                { value: 'false', label: '仅在线申请' },
                { value: 'true', label: '仅历史导入' },
              ]}
            />
          </div>
        </div>

        {loading && (
          <div style={{ marginTop: 'var(--s-5)' }}>
            <ProgressBar indeterminate />
            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 6 }}>正在生成 Excel 文件并写入审计日志，请稍候…</div>
          </div>
        )}

        {resultInfo && (
          <div style={{ marginTop: 'var(--s-5)' }}>
            <Alert tone="success" title="导出已完成">
              文件名：<strong>{resultInfo.fileName}</strong>（大小约 {(resultInfo.bytes / 1024).toFixed(1)} KB，耗时 {resultInfo.ms} ms）。
              浏览器下载同时，服务器已在 <code>Data/exports/</code> 目录留存同一份文件备份。
            </Alert>
          </div>
        )}

        <div style={{ marginTop: 'var(--s-6)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid var(--line)', paddingTop: 'var(--s-4)' }}>
          <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>导出列：序号、完整文号、模板名称、发文标题、申请人、申请时间、审核人、批准时间、状态、审核意见、数据来源</span>
          <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
            <Button
              variant="secondary"
              disabled={loading}
              onClick={() => {
                setSelectedTpls([])
                setStatuses([])
                setApplicantKw('')
                setKeyword('')
                setFrom('')
                setTo('')
                setIsImported('')
              }}
            >
              清空条件
            </Button>
            <Button variant="primary" loading={loading} onClick={handleExport} data-testid="export-submit">
              <Icon name="export" size={16} /> 生成并下载 Excel
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
