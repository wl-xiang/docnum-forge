import React, { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, downloadFile } from '../lib/api'
import type { AuditLog, Page, Workspace } from '../lib/types'
import { AUDIT_ACTIONS, auditActionLabel, formatBytes, formatDateTime } from '../lib/format'
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Pagination,
  ProgressBar,
  Select,
  SkeletonRows,
  TextInput,
  useToast,
} from '../components/ui'
import { GuardSuperAdmin } from '../components/Layout'
import { Icon } from '../components/icons'
import { DateInput } from '../components/DateInput'

interface BackupItem {
  fileName: string
  filePath: string
  size: number
  modTime: string
}

interface CleanupResult {
  deletedCount: number
  cutoff: string
  archiveFile: string
}

function prettyDetail(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch (e) {
    return raw
  }
}

export default function AdminAuditPage() {
  return (
    <GuardSuperAdmin>
      <AdminAuditInner />
    </GuardSuperAdmin>
  )
}

function AdminAuditInner() {
  const toast = useToast()
  const qc = useQueryClient()

  const [page, setPage] = useState(1)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [actorKw, setActorKw] = useState('')
  const [actorKwInput, setActorKwInput] = useState('')
  const [wsId, setWsId] = useState('')
  const [action, setAction] = useState('')
  const [keyword, setKeyword] = useState('')
  const [keywordInput, setKeywordInput] = useState('')
  const [expanded, setExpanded] = useState<Record<number, boolean>>({})

  const buildFilterQs = () => {
    const qs = new URLSearchParams()
    if (from) qs.set('from', from)
    if (to) qs.set('to', to)
    if (actorKw) qs.set('actorKw', actorKw)
    if (wsId) qs.set('workspaceId', wsId)
    if (action) qs.set('action', action)
    if (keyword) qs.set('keyword', keyword)
    return qs.toString()
  }

  const auditQuery = useQuery({
    queryKey: ['audit-logs', page, from, to, actorKw, wsId, action, keyword],
    queryFn: () => {
      const qs = buildFilterQs()
      return api.get<Page<AuditLog>>('/audit-logs?page=' + page + '&pageSize=20' + (qs ? '&' + qs : ''))
    },
  })

  const wsQuery = useQuery({
    queryKey: ['workspaces', 'admin-audit-filter'],
    queryFn: () => api.get<{ items: Workspace[] }>('/workspaces'),
  })

  const backupsQuery = useQuery({
    queryKey: ['system-backups'],
    queryFn: () => api.get<{ items: BackupItem[] }>('/system/backups'),
  })

  const [backupLoading, setBackupLoading] = useState(false)
  const [lastBackup, setLastBackup] = useState<BackupItem | null>(null)
  const [days, setDays] = useState('730')
  const [cleanupConfirm, setCleanupConfirm] = useState(false)
  const [cleanupLoading, setCleanupLoading] = useState(false)
  const [cleanupResult, setCleanupResult] = useState<CleanupResult | null>(null)
  const [exporting, setExporting] = useState(false)

  const items = auditQuery.data?.items || []
  const backups = backupsQuery.data?.items || []

  const doBackup = async () => {
    setBackupLoading(true)
    try {
      const res = await api.post<BackupItem>('/system/backup', {})
      setLastBackup(res)
      toast.success('数据库备份完成：' + res.fileName)
      qc.invalidateQueries({ queryKey: ['system-backups'] })
    } catch (err) {
      toast.error(err)
    } finally {
      setBackupLoading(false)
    }
  }

  const doCleanup = async () => {
    const n = Number(days)
    if (!Number.isFinite(n) || n < 30 || n > 3650) {
      toast.toast('warning', '保留天数需在 30–3650 之间')
      return
    }
    setCleanupConfirm(true)
  }

  const runCleanup = async () => {
    setCleanupLoading(true)
    try {
      const res = await api.post<CleanupResult>('/audit-logs/cleanup', { olderThanDays: Number(days), confirm: true })
      setCleanupResult(res)
      setCleanupConfirm(false)
      toast.success('审计日志归档清理完成：清理 ' + res.deletedCount + ' 条')
      qc.invalidateQueries({ queryKey: ['audit-logs'] })
    } catch (err) {
      toast.error(err)
    } finally {
      setCleanupLoading(false)
    }
  }

  const doExport = async () => {
    setExporting(true)
    try {
      const qs = buildFilterQs()
      await downloadFile('/audit-logs/export' + (qs ? '?' + qs : ''), '审计日志导出.xlsx', 120000)
      toast.success('审计日志已按当前筛选条件导出')
    } catch (err) {
      toast.error(err)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">审计与系统运维</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>全部关键操作留痕（脱敏存储） · 数据库在线备份 · 到期审计日志先归档 xlsx 后删除。</p>
        </div>
      </div>

      {/* Filter card */}
      <div className="card card-pad-4" style={{ marginBottom: 'var(--s-4)' }}>
        <div className="filter-grid filter-grid-6">
          <DateInput label="开始日期" data-testid="audit-from-date" value={from} onChange={(v) => { setFrom(v); setPage(1) }} />
          <DateInput label="结束日期" data-testid="audit-to-date" value={to} onChange={(v) => { setTo(v); setPage(1) }} />
          <TextInput label="操作人（姓名/账号）" value={actorKwInput} onChange={(e) => setActorKwInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setActorKw(actorKwInput.trim()); setPage(1) } }} />
          <Select label="工作区" value={wsId} onChange={(v) => { setWsId(v); setPage(1) }} options={[{ value: '', label: '全部工作区 / 全局' }].concat((wsQuery.data?.items || []).map((w) => ({ value: String(w.id), label: w.name })))} />
          <Select
            label="动作类型"
            value={action}
            onChange={(v) => { setAction(v); setPage(1) }}
            options={[{ value: '', label: '全部动作' }].concat(AUDIT_ACTIONS.map((a) => ({ value: a.value, label: a.label + '（' + a.value + '）' })))}
          />
          <TextInput label="详情关键字" value={keywordInput} onChange={(e) => setKeywordInput(e.target.value)} placeholder="如 self_review / 文号" onKeyDown={(e) => { if (e.key === 'Enter') { setKeyword(keywordInput.trim()); setPage(1) } }} />
        </div>
        <div className="filter-footer">
          <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>支持按时间段、操作人、工作区、动作类型与详情关键字组合筛选</span>
          <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
            <Button variant="primary" onClick={() => { setActorKw(actorKwInput.trim()); setKeyword(keywordInput.trim()); setPage(1) }}>查询审计日志</Button>
            <Button variant="secondary" loading={exporting} onClick={doExport} data-testid="audit-export-btn">导出 xlsx</Button>
          </div>
        </div>
      </div>

      {/* Audit table */}
      <div className="card card-pad-4" data-dense={items.length > 50 ? 'true' : 'false'}>
        <div className="table-shell">
          <div className="table-scroll">
            <table className="ui-table cols-8" data-testid="audit-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>工作区</th>
                  <th>动作</th>
                  <th>目标类型</th>
                  <th>目标 ID</th>
                  <th>来源 IP</th>
                  <th className="col-actions">详情</th>
                </tr>
              </thead>
              <tbody>
                {auditQuery.isLoading ? (
                  <SkeletonRows rows={6} cols={8} />
                ) : items.length === 0 ? (
                  <tr><td colSpan={8}><EmptyState compact title="没有符合条件的审计日志" description="系统每次登录、申请、审核、导入、导出等关键操作都会自动留痕。" /></td></tr>
                ) : (
                  items.map((l) => (
                    <React.Fragment key={l.id}>
                      <tr data-audit-row={l.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatDateTime(l.createdAt)}</td>
                        <td style={{ fontWeight: 600 }}>{l.actorName || '—'}</td>
                        <td>{l.workspaceName || <span style={{ color: 'var(--fg-muted)' }}>全局</span>}</td>
                        <td>
                          <div>{auditActionLabel(l.action)}</div>
                          <div style={{ fontSize: 11, color: 'var(--fg-muted)', fontFamily: 'monospace' }}>{l.action}</div>
                        </td>
                        <td style={{ fontSize: 12 }}>{l.targetType || '—'}</td>
                        <td className="text-mono-num" style={{ fontSize: 12 }}>{l.targetId || '—'}</td>
                        <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{l.ip || '—'}</td>
                        <td className="col-actions">
                          <Button size="sm" variant="secondary" data-testid={'audit-detail-' + l.id} onClick={() => setExpanded((prev) => ({ ...prev, [l.id]: !prev[l.id] }))}>
                            {expanded[l.id] ? '收起' : '展开详情'}
                          </Button>
                        </td>
                      </tr>
                      {expanded[l.id] && (
                        <tr data-audit-detail-row={l.id}>
                          <td colSpan={8} style={{ background: 'var(--table-head-bg)' }}>
                            <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginBottom: 6 }}>脱敏详情 JSON（密码、Token 等敏感字段不会出现在此处）</div>
                            <pre
                              data-testid="audit-detail-json"
                              style={{ margin: 0, fontFamily: 'Consolas, monospace', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: 'var(--input-bg)', padding: 'var(--s-3)', borderRadius: 'var(--r-md)', border: '1px solid var(--line)', maxHeight: 320, overflow: 'auto', color: 'var(--fg)' }}
                            >
                              {prettyDetail(l.detail || '{}')}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <Pagination page={page} pageSize={20} total={auditQuery.data?.total || 0} onChange={setPage} />
      </div>

      {/* Operations: backup + audit cleanup */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 'var(--s-4)' }}>
        <div className="card card-padded">
          <h2 className="section-title">数据库在线备份</h2>
          <p style={{ fontSize: 13, color: 'var(--fg-muted)', margin: '0 0 var(--s-3) 0' }}>使用 SQLite 在线备份 API 在单写者保护下生成一致性快照，保存在 <code>Data/backups/</code>。</p>
          <Button variant="primary" loading={backupLoading} onClick={doBackup} icon={<Icon name="archive" size={16} />} data-testid="manual-backup-btn">
            立即执行备份
          </Button>
          {backupLoading && (
            <div style={{ marginTop: 'var(--s-3)' }}><ProgressBar indeterminate /></div>
          )}
          {lastBackup && (
            <div style={{ marginTop: 'var(--s-3)' }}>
              <Alert tone="success">备份成功：{lastBackup.fileName}（{formatBytes(lastBackup.size)}）</Alert>
            </div>
          )}
          <div style={{ marginTop: 'var(--s-4)', fontSize: 12, color: 'var(--fg-muted)', marginBottom: 'var(--s-2)' }}>最近备份文件</div>
          <div className="table-shell">
            <div className="table-scroll">
              <table className="ui-table cols-3">
              <thead><tr><th>文件名</th><th>大小</th><th>修改时间</th></tr></thead>
              <tbody>
                {backups.length === 0 ? (
                  <tr><td colSpan={3} style={{ color: 'var(--fg-muted)' }}>暂无备份文件</td></tr>
                ) : (
                  backups.slice(0, 5).map((b) => (
                    <tr key={b.filePath}>
                      <td style={{ fontSize: 12 }}>{b.fileName}</td>
                      <td style={{ fontSize: 12 }}>{formatBytes(b.size)}</td>
                      <td style={{ fontSize: 12 }}>{formatDateTime(b.modTime)}</td>
                    </tr>
                  ))
                )}
              </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="card card-padded">
          <h2 className="section-title">到期审计归档清理</h2>
          <p style={{ fontSize: 13, color: 'var(--fg-muted)', margin: '0 0 var(--s-3) 0' }}>
            按保留天数筛选到期审计日志：<strong>先导出为 xlsx 归档文件到 Data/backups/</strong>，确认文件写入成功后再在事务中删除原记录，杜绝先删后备导致审计丢失。默认保留 730 天（2 年）。
          </p>
          <TextInput label="保留最近 N 天内的审计日志（30–3650）" value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))} />
          <div style={{ marginTop: 'var(--s-4)' }}>
            <Button variant="danger-outline" onClick={doCleanup} disabled={cleanupLoading} data-testid="audit-cleanup-btn">
              归档并清理到期日志
            </Button>
          </div>
          {cleanupResult && (
            <div style={{ marginTop: 'var(--s-3)' }} data-testid="cleanup-result">
              <Alert tone="info" title={'本次已清理 ' + cleanupResult.deletedCount + ' 条到期日志'}>
                截止时间：{formatDateTime(cleanupResult.cutoff)}<br />
                归档文件：<code>{cleanupResult.archiveFile}</code><br />
                请将该归档文件离线备份至专用存储介质。
              </Alert>
            </div>
          )}
          <div style={{ marginTop: 'var(--s-3)', fontSize: 12, color: 'var(--fg-muted)' }}>
            <Badge kind="neutral">运维提示</Badge> 定期清理仅作用于已到期记录；删除操作本身也会作为一条新的审计事件写入日志。
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={cleanupConfirm}
        title="确认归档并清理到期审计日志？"
        message={'系统将把 ' + days + ' 天之前的审计日志导出为 xlsx 归档文件（存入服务器 Data/backups/ 目录），确认归档文件完整写入后再从数据库删除这些记录。\n\n删除后线上库不再展示这些旧日志，但归档 xlsx 可随时打开核查。确认继续？'}
        danger
        confirmText="确认归档并清理"
        loading={cleanupLoading}
        onCancel={() => setCleanupConfirm(false)}
        onConfirm={runCleanup}
      />
    </div>
  )
}
