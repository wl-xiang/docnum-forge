import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import type { Block, Template, TemplatePreview } from '../lib/types'
import { useAuth } from '../lib/auth'
import { validateBlocks } from '../lib/blocks'
import { validateTemplateName } from '../lib/validate'
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Modal,
  SkeletonRows,
  StatusBadge,
  Tabs,
  TextInput,
  useToast,
} from '../components/ui'
import { BlockBuilder } from '../components/BlockBuilder'
import { GuardWorkspaceAdmin, NoWorkspaceGuard } from '../components/Layout'
import { Icon } from '../components/icons'
import { TestBadge } from '../components/TestBadge'

interface EditorState {
  mode: 'create' | 'edit' | 'clone'
  id?: number
  name: string
  blocks: Block[]
  padWidth: number
  maxNumber: number
  highlightYear: boolean
}

export default function TemplatesPage() {
  return (
    <NoWorkspaceGuard>
      <GuardWorkspaceAdmin>
        <TemplatesInner />
      </GuardWorkspaceAdmin>
    </NoWorkspaceGuard>
  )
}

function TemplatesInner() {
  const { currentWorkspaceId: wsId, currentWorkspace } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()

  const [tab, setTab] = useState<'active' | 'archived'>('active')
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [editorErr, setEditorErr] = useState('')
  const [archiveTarget, setArchiveTarget] = useState<Template | null>(null)
  const [cloneSource, setCloneSource] = useState<Template | null>(null)
  const [cloneName, setCloneName] = useState('')
  const [previewPayload, setPreviewPayload] = useState<{ blocks: Block[]; padWidth: number } | null>(null)

  const listQuery = useQuery({
    queryKey: ['templates', wsId, 'all'],
    queryFn: () => api.get<{ items: Template[] }>('/workspaces/' + wsId + '/templates?status=all'),
    enabled: wsId > 0,
  })

  const allTemplates = listQuery.data?.items || []
  const activeList = useMemo(() => allTemplates.filter((t) => t.status === 'active'), [allTemplates])
  const archivedList = useMemo(() => allTemplates.filter((t) => t.status === 'archived'), [allTemplates])
  const shown = tab === 'active' ? activeList : archivedList

  // Debounced server-side preview validation
  useEffect(() => {
    if (!editor) {
      setPreviewPayload(null)
      return
    }
    const t = setTimeout(() => {
      setPreviewPayload({ blocks: editor.blocks, padWidth: editor.padWidth })
    }, 350)
    return () => clearTimeout(t)
  }, [editor])

  const serverPreview = useQuery({
    queryKey: ['template-preview', wsId, previewPayload],
    queryFn: () =>
      api.post<TemplatePreview>(
        '/workspaces/' + wsId + '/templates/preview',
        { blocks: previewPayload?.blocks || [], padWidth: previewPayload?.padWidth || 0, sampleNumber: 34 },
        { timeoutMs: 10000 }
      ),
    enabled: wsId > 0 && !!previewPayload && !!editor,
  })

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['templates'] })
  }

  const saveMut = useMutation({
    mutationFn: (st: EditorState) => {
      const body = { name: st.name.trim(), blocks: st.blocks, padWidth: st.padWidth, maxNumber: st.maxNumber }
      if (st.mode === 'create') {
        return api.post<Template>('/workspaces/' + wsId + '/templates', body)
      }
      return api.put<Template>('/workspaces/' + wsId + '/templates/' + st.id, body)
    },
    onSuccess: (_res, vars) => {
      toast.success(vars.mode === 'create' ? '文号模板已创建' : '文号模板已保存')
      setEditor(null)
      invalidate()
    },
    onError: (err) => {
      setEditorErr(err instanceof Error ? err.message : '保存失败')
    },
  })

  const archiveMut = useMutation({
    mutationFn: (id: number) => api.post<Template>('/workspaces/' + wsId + '/templates/' + id + '/archive', {}),
    onSuccess: () => {
      toast.success('模板已归档')
      setArchiveTarget(null)
      invalidate()
    },
    onError: (err) => {
      setArchiveTarget(null)
      toast.error(err) // e.g. 409 pending 申请存在，显示后端中文原因
    },
  })

  const unarchiveMut = useMutation({
    mutationFn: (id: number) => api.post<Template>('/workspaces/' + wsId + '/templates/' + id + '/unarchive', {}),
    onSuccess: () => {
      toast.success('已取消归档，模板恢复可用')
      invalidate()
    },
    onError: (err) => toast.error(err),
  })

  const cloneMut = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) =>
      api.post<Template>('/workspaces/' + wsId + '/templates/' + id + '/clone', { name }),
    onSuccess: (tpl) => {
      toast.success('已克隆模板副本，请核对高亮年份后保存')
      setCloneSource(null)
      invalidate()
      setEditor({
        mode: 'clone',
        id: tpl.id,
        name: tpl.name,
        blocks: tpl.blocks.map((b) => ({ ...b })),
        padWidth: tpl.padWidth,
        maxNumber: tpl.maxNumber,
        highlightYear: true,
      })
      setEditorErr('')
    },
    onError: (err) => toast.error(err),
  })

  const handleSave = () => {
    if (!editor) return
    setEditorErr('')
    const nameErr = validateTemplateName(editor.name)
    if (nameErr) {
      setEditorErr(nameErr)
      return
    }
    const blockErrs = validateBlocks(editor.blocks)
    if (blockErrs.length > 0) {
      setEditorErr(blockErrs.join(' '))
      return
    }
    saveMut.mutate(editor)
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">模板管理</h1>
          <p style={{ color: 'var(--fg-muted)', margin: 'var(--s-1) 0 0' }}>
            当前工作区：{currentWorkspace?.name} · 使用拖拽块构建文号格式，支持克隆跨年与归档隔离。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--s-3)', alignItems: 'center' }}>
          <Tabs
            active={tab}
            onChange={(k) => setTab(k as 'active' | 'archived')}
            items={[
              { key: 'active', label: '在用模板', count: activeList.length },
              { key: 'archived', label: '归档区', count: archivedList.length },
            ]}
          />
          <Button
            variant="primary"
            icon={<Icon name="plus" size={16} />}
            data-testid="create-template-btn"
            onClick={() => {
              const y = String(new Date().getFullYear())
              setEditor({
                mode: 'create',
                name: '',
                blocks: [
                  { type: 'text', value: '文号〔' },
                  { type: 'year', value: y },
                  { type: 'text', value: '〕' },
                  { type: 'number' },
                  { type: 'text', value: '号' },
                ],
                padWidth: 0,
                maxNumber: 0,
                highlightYear: false,
              })
              setEditorErr('')
            }}
          >
            新建模板
          </Button>
        </div>
      </div>

      <div className="card card-pad-4">
        <div className="table-shell">
          <div className="table-scroll">
            <table className="ui-table cols-9" data-testid="templates-table">
              <thead>
                <tr>
                  <th>模板名称</th>
                  <th>模板 ID</th>
                  <th>块数</th>
                  <th>格式样例</th>
                  <th>块结构</th>
                  <th>补零位数</th>
                  <th>序号上限</th>
                  <th>状态</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {listQuery.isLoading ? (
                  <SkeletonRows rows={4} cols={9} />
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={9}>
                      <EmptyState
                        compact
                        title={tab === 'active' ? '暂无在用模板' : '归档区为空'}
                        description={tab === 'active' ? '点击右上角“新建模板”，拖拽构建你的第一个文号格式。' : '归档的模板会移到这里，取消归档后可恢复使用。'}
                      />
                    </td>
                  </tr>
                ) : (
                  shown.map((t) => (
                    <tr key={t.id} data-tpl-row={t.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{t.name} <TestBadge show={t.isTest} /></div>
                      </td>
                      <td className="text-mono-num" style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{t.id}</td>
                      <td style={{ fontSize: 12, color: 'var(--fg-muted)' }}>{t.blocks.length} 个</td>
                      <td>
                        <span className="text-mono-num" style={{ fontWeight: 600, color: 'var(--primary)', fontSize: 14 }}>{t.sample}</span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--s-1)', maxWidth: 320 }}>
                          {t.blocks.slice(0, 6).map((b, i) => (
                            <Badge key={i} kind={b.type === 'number' ? 'primary' : b.type === 'year' ? 'warning' : 'neutral'}>
                              {b.type === 'text' ? (b.value || '空文本') : b.type === 'year' ? b.value : '序号'}
                            </Badge>
                          ))}
                          {t.blocks.length > 6 && <Badge kind="neutral">+{t.blocks.length - 6}</Badge>}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{t.padWidth > 0 ? t.padWidth + ' 位' : '不补零'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{t.maxNumber > 0 ? t.maxNumber : '不限'}</td>
                      <td><StatusBadge status={t.status} /></td>
                      <td className="col-actions">
                        <Button size="sm" variant="secondary" onClick={() => { setEditor({ mode: 'edit', id: t.id, name: t.name, blocks: t.blocks.map((b) => ({ ...b })), padWidth: t.padWidth, maxNumber: t.maxNumber, highlightYear: false }); setEditorErr('') }}>
                          编辑
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => { setCloneSource(t); setCloneName(t.name + '-副本') }}>克隆</Button>
                        {t.status === 'active' ? (
                          <Button size="sm" variant="danger-outline" onClick={() => setArchiveTarget(t)} data-testid={'archive-btn-' + t.id}>归档</Button>
                        ) : (
                          <Button size="sm" variant="primary" loading={unarchiveMut.isPending} onClick={() => unarchiveMut.mutate(t.id)}>取消归档</Button>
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

      {/* Template create/edit/clone modal */}
      <Modal
        open={!!editor}
        title={editor?.mode === 'create' ? '新建文号模板' : editor?.mode === 'clone' ? '编辑克隆副本（核对年份）' : '编辑文号模板'}
        width={920}
        onClose={() => setEditor(null)}
        preventClose={saveMut.isPending}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditor(null)} disabled={saveMut.isPending}>取消</Button>
            <Button variant="primary" onClick={handleSave} loading={saveMut.isPending} data-testid="save-template-btn">保存模板</Button>
          </>
        }
      >
        {editor && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
            {editorErr && <Alert tone="danger">{editorErr}</Alert>}
            <TextInput
              label="模板名称"
              required
              value={editor.name}
              onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              placeholder="例如：粤政办发文字号、部门发文字号"
              data-testid="template-name-input"
            />
            <BlockBuilder
              blocks={editor.blocks}
              onChange={(blocks) => setEditor((prev) => (prev ? { ...prev, blocks } : prev))}
              padWidth={editor.padWidth}
              onPadWidthChange={(padWidth) => setEditor((prev) => (prev ? { ...prev, padWidth } : prev))}
              maxNumber={editor.maxNumber}
              onMaxNumberChange={(maxNumber) => setEditor((prev) => (prev ? { ...prev, maxNumber } : prev))}
              highlightYear={editor.highlightYear}
              onDismissHighlight={() => setEditor((prev) => (prev ? { ...prev, highlightYear: false } : prev))}
              previewNumber={34}
            />

            <div style={{ padding: 'var(--s-3) var(--s-4)', borderRadius: 'var(--r-lg)', background: 'var(--table-bg)', border: '1px solid var(--line)', fontSize: 12 }}>
              <div style={{ fontWeight: 600, color: 'var(--fg-muted)', marginBottom: 'var(--s-1)' }}>服务端实时校验与预览（序号 34）：</div>
              {serverPreview.isLoading ? (
                <span style={{ color: 'var(--fg-muted)' }}>校验中…</span>
              ) : serverPreview.data ? (
                serverPreview.data.valid ? (
                  <span data-testid="server-preview-result" style={{ color: 'var(--success)', fontWeight: 600 }}>
                    服务端校验通过 · 示例文号：{serverPreview.data.render}
                  </span>
                ) : (
                  <span data-testid="server-preview-result" style={{ color: 'var(--danger)' }}>
                    {serverPreview.data.errors.join(' ')}
                  </span>
                )
              ) : serverPreview.isError ? (
                <span style={{ color: 'var(--warning)' }}>服务端预览暂不可用，已使用本地规则校验。</span>
              ) : (
                <span style={{ color: 'var(--fg-muted)' }}>输入格式后自动校验</span>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Clone prompt */}
      <Modal
        open={!!cloneSource}
        title={'克隆模板：' + (cloneSource?.name || '')}
        onClose={() => setCloneSource(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCloneSource(null)}>取消</Button>
            <Button variant="primary" loading={cloneMut.isPending} onClick={() => cloneSource && cloneMut.mutate({ id: cloneSource.id, name: cloneName.trim() })}>
              生成克隆副本
            </Button>
          </>
        }
      >
        <p style={{ fontSize: 13, color: 'var(--fg-muted)', marginTop: 0 }}>
          克隆会复制原模板的块结构并生成独立新游标（不影响原模板）。生成后将打开副本编辑器并高亮年份块，便于跨年调整。
        </p>
        <TextInput label="副本名称" value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="留空时自动命名为原名加“副本”" data-testid="clone-name-input" />
      </Modal>

      <ConfirmDialog
        open={!!archiveTarget}
        title="确认归档该模板？"
        message={archiveTarget ? '模板「' + archiveTarget.name + '」归档后将移入归档区，不可再用于新申请或历史导入。\n\n注意：若该模板下仍有待审核（pending）申请，系统将拒绝本次归档，需先处理完待审申请。已有历史记录和文号不受影响。' : ''}
        confirmText="确认归档"
        danger
        loading={archiveMut.isPending}
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => archiveTarget && archiveMut.mutate(archiveTarget.id)}
      />
    </div>
  )
}
