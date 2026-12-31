import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ProgressBar,
  TextInput,
  useToast,
} from '../components/ui'
import { GuardSuperAdmin } from '../components/Layout'
import type { SeedStatusResponse, SeedGenerateResult, PurgeSeedResult } from '../lib/types'

export default function AdminSeedPage() {
  return (
    <GuardSuperAdmin>
      <AdminSeedInner />
    </GuardSuperAdmin>
  )
}

function AdminSeedInner() {
  const toast = useToast()
  const qc = useQueryClient()

  const [wsCount, setWsCount] = useState('2')
  const [usersPerWs, setUsersPerWs] = useState('5')
  const [tplsPerWs, setTplsPerWs] = useState('2')
  const [appsPerTpl, setAppsPerTpl] = useState('30')
  const [seedVal, setSeedVal] = useState('0')
  const [lastResult, setLastResult] = useState<SeedGenerateResult | null>(null)
  const [lastPurge, setLastPurge] = useState<PurgeSeedResult | null>(null)
  const [purgeConfirm, setPurgeConfirm] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)

  const statusQuery = useQuery({
    queryKey: ['seed-status'],
    queryFn: () => api.get<SeedStatusResponse>('/admin/seed/status'),
    retry: false,
    refetchOnWindowFocus: false,
  })

  const genMut = useMutation({
    mutationFn: () => {
      const body = {
        workspaces: Number(wsCount || '2'),
        usersPerWorkspace: Number(usersPerWs || '5'),
        templatesPerWorkspace: Number(tplsPerWs || '2'),
        applicationsPerTemplate: Number(appsPerTpl || '30'),
        seed: Number(seedVal || '0'),
      }
      return api.post<SeedGenerateResult>('/admin/seed', body, { timeoutMs: 180000 })
    },
    onSuccess: (res) => {
      setLastResult(res)
      setLastPurge(null)
      toast.success('测试数据生成完成：' + res.applications + ' 条申请 · 密码 test@1234')
      qc.invalidateQueries({ queryKey: ['seed-status'] })
      qc.invalidateQueries({ queryKey: ['workspaces'] })
      qc.invalidateQueries({ queryKey: ['templates'] })
      qc.invalidateQueries({ queryKey: ['pool-stats'] })
    },
    onError: (err) => toast.error(err),
  })

  const purgeMut = useMutation({
    mutationFn: (batchId: number) =>
      api.post<PurgeSeedResult>('/admin/seed/purge', { batchId }, { timeoutMs: 120000 }),
    onSuccess: (res) => {
      setLastPurge(res)
      setLastResult(null)
      setPurgeConfirm(false)
      toast.success('测试批次已精确清除（含申请、文号池、模板、成员与用户）')
      qc.invalidateQueries({ queryKey: ['seed-status'] })
      qc.invalidateQueries({ queryKey: ['workspaces'] })
      qc.invalidateQueries({ queryKey: ['templates'] })
      qc.invalidateQueries({ queryKey: ['pool-stats'] })
    },
    onError: (err) => {
      setPurgeConfirm(false)
      toast.error(err)
    },
  })

  const busy = genMut.isPending || purgeMut.isPending
  useEffect(() => {
    if (!busy) return
    const start = Date.now()
    setElapsedSec(0)
    const t = setInterval(() => setElapsedSec(Math.floor((Date.now() - start) / 1000)), 500)
    return () => clearInterval(t)
  }, [busy])

  // enable_seed=false -> endpoint returns 404 or {enabled:false}
  const disabledByConfig =
    (statusQuery.isError && ((statusQuery.error as { status?: number })?.status === 404 || statusQuery.error instanceof Error)) ||
    (statusQuery.data ? !statusQuery.data.enabled : false)

  const status = statusQuery.data

  if (statusQuery.isLoading) {
    return (
      <div className="card card-padded">
        <div className="skeleton" style={{ height: 24, width: 200, marginBottom: 'var(--s-4)' }} />
        <ProgressBar indeterminate />
      </div>
    )
  }

  if (disabledByConfig) {
    return (
      <div>
        <div className="page-header">
          <div>
            <h1 className="page-title">生成测试数据</h1>
            <p style={{ color: 'var(--fg-muted)' }}>安全开关控制的功能，生产环境默认关闭。</p>
          </div>
        </div>
        <div className="card card-padded" style={{ maxWidth: 760 }}>
          <Alert tone="info" title="测试数据功能未启用（app.enable_seed = false）" >
            为防止误操作污染正式业务数据，测试数据生成默认关闭。如需在演示或测试环境中开启，请任选一种方式后重启服务：
            <ul style={{ margin: 'var(--s-2) 0 0', paddingLeft: 'var(--s-5)' }}>
              <li>在 <code>config.json</code> 中将 <code>app.enable_seed</code> 设为 <code>true</code>；或</li>
              <li>启动时添加命令行参数 <code>--enable-seed</code>。</li>
            </ul>
          </Alert>
          <p style={{ fontSize: 13, color: 'var(--fg-muted)', marginBottom: 0 }}>
            未开启时后端生成接口返回 404，界面不会报错白屏；「生成测试数据」菜单仍保留在系统管理中，可随时回来查看该功能的开启方式。种子测试账号统一密码为 <code>test@1234</code>。
          </p>
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">生成测试数据</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            自动随机生成工作区与用户（每个工作区首位用户为管理员，其余为普通成员），全部样例数据均通过系统真实服务流程创建（真实账号、真实 bcrypt 哈希、真实申请与审核状态机），测试账号密码统一为 <strong>test@1234</strong>。
          </p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(320px, 1fr)', gap: 'var(--s-4)', alignItems: 'stretch' }}>
        <div className="card card-padded">
          <h2 className="section-title">配置并生成测试批次</h2>
          <Alert tone="warning">
            每次生成会创建独立的「样例·」前缀工作区与独立测试账号，不影响已有正式工作区。测试账号全部使用统一密码 <strong>test@1234</strong>。
          </Alert>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 'var(--s-4)', marginTop: 'var(--s-4)' }}>
            <TextInput label="工作区数量（1–5）" value={wsCount} onChange={(e) => setWsCount(e.target.value.replace(/[^0-9]/g, ''))} />
            <TextInput label="每工作区用户数（2–20）" value={usersPerWs} onChange={(e) => setUsersPerWs(e.target.value.replace(/[^0-9]/g, ''))} />
            <TextInput label="每工作区模板数（1–5）" value={tplsPerWs} onChange={(e) => setTplsPerWs(e.target.value.replace(/[^0-9]/g, ''))} />
            <TextInput label="每模板申请数（1–200）" value={appsPerTpl} onChange={(e) => setAppsPerTpl(e.target.value.replace(/[^0-9]/g, ''))} />
          </div>

          {busy && (
            <div style={{ marginTop: 'var(--s-4)' }}>
              <ProgressBar indeterminate />
              <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 6 }}>
                正在通过真实业务流程生成数据，已耗时 {elapsedSec} 秒。包含密码哈希与完整申请/审核/回池流转，请耐心等待，禁止重复点击。
              </div>
            </div>
          )}

          <div style={{ marginTop: 'var(--s-4)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 'var(--s-3)', alignItems: 'start' }}>
            <TextInput label="随机种子（0 = 每次随机）" value={seedVal} onChange={(e) => setSeedVal(e.target.value.replace(/[^0-9]/g, ''))} />
            <div className="inline-field-action">
              <Button variant="primary" loading={genMut.isPending} disabled={busy} onClick={() => genMut.mutate()} data-testid="seed-generate-btn">
                一键生成测试数据
              </Button>
            </div>
          </div>
        </div>

        <div className="card card-padded" data-testid="seed-status-card">
          <h2 className="section-title">当前种子批次状态</h2>
          {status?.exists && status.latest ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', marginBottom: 'var(--s-3)' }}>
                <Badge kind="primary">批次 #{status.latest.id}</Badge>
                <Badge kind="neutral">累计 {status.batches} 个批次</Badge>
              </div>
              <div style={{ fontSize: 13, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--s-2)' }}>
                <div>工作区：<strong>{status.latest.workspaces}</strong></div>
                <div>用户：<strong>{status.latest.users}</strong></div>
                <div>模板：<strong>{status.latest.templates}</strong></div>
                <div>申请：<strong>{status.latest.applications}</strong></div>
              </div>
              <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-2)' }}>
                生成时间：{status.latest.createdAt}
              </div>
              <div style={{ marginTop: 'var(--s-4)', borderTop: '1px solid var(--line)', paddingTop: 'var(--s-3)' }}>
                <Button variant="danger-outline" disabled={busy} onClick={() => setPurgeConfirm(true)} data-testid="seed-purge-btn">
                  清除该批测试数据
                </Button>
              </div>
            </div>
          ) : (
            <EmptyState compact title="当前没有已生成的种子批次" description="点击左侧「一键生成测试数据」创建演示数据。" />
          )}
        </div>
      </div>

      {lastResult && (
        <div className="card card-padded" style={{ marginTop: 'var(--s-4)' }} data-testid="seed-generate-result">
          <h2 className="section-title">
            最近一次生成结果 <Badge kind="success">批次 #{lastResult.batchId} · 耗时 {lastResult.elapsedMs} ms</Badge>
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 'var(--s-3)', marginBottom: 'var(--s-4)' }}>
            <div>工作区：<strong>{lastResult.workspaces}</strong></div>
            <div>用户数：<strong>{lastResult.users}</strong></div>
            <div>模板数：<strong>{lastResult.templates}</strong></div>
            <div>申请总数：<strong>{lastResult.applications}</strong></div>
            <div>回池可用号：<strong>{lastResult.availableNumbers}</strong></div>
          </div>
          <div style={{ fontSize: 13, marginBottom: 'var(--s-2)' }}>
            样例登录账号（密码均为 <code style={{ color: 'var(--primary)', fontWeight: 700 }}>{lastResult.seedPassword}</code>）：
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--s-2)', marginBottom: 'var(--s-3)' }}>
            {lastResult.sampleAccounts.map((u) => (
              <Badge key={u} kind="primary">{u}</Badge>
            ))}
          </div>
          <Alert tone="info" title="用样例账号走通全流程">
            打开无痕窗口或新标签页，使用上述任一账号（密码 <code>test@1234</code>）登录，即可体验「申请文号 → 我的申请撤销回池 → 重新申请取最小号」，管理员账号还可体验「审核通过 / 驳回 / 批量审核」。
            <div style={{ marginTop: 'var(--s-2)' }}><Link to="/apply"><Button size="sm" variant="secondary">前往申请页</Button></Link></div>
          </Alert>
        </div>
      )}

      {lastPurge && (
        <div className="card card-padded" style={{ marginTop: 'var(--s-4)' }} data-testid="seed-purge-result">
          <h2 className="section-title">清除完成统计</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--s-2)', fontSize: 13 }}>
            <div>申请：{lastPurge.deletedApplications}</div>
            <div>文号池记录：{lastPurge.deletedNumbers}</div>
            <div>序号游标：{lastPurge.deletedSequences}</div>
            <div>模板：{lastPurge.deletedTemplates}</div>
            <div>成员关系：{lastPurge.deletedMembers}</div>
            <div>工作区：{lastPurge.deletedWorkspaces}</div>
            <div>用户：{lastPurge.deletedUsers}</div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={purgeConfirm}
        title="确认清除测试批次？"
        message="系统将按批次记录精确删除该批次创建的全部申请、文号池行、序号游标、模板、成员关系、工作区与测试账号。\n\n若该批次的工作区中混入了人工创建的真实申请数据，系统将拒绝清除以保护真实数据。确认清除？"
        danger
        confirmText="确认清除测试数据"
        loading={purgeMut.isPending}
        onCancel={() => setPurgeConfirm(false)}
        onConfirm={() => {
          const bid = status?.latest?.id || lastResult?.batchId
          if (bid) purgeMut.mutate(bid)
        }}
      />
    </div>
  )
}
