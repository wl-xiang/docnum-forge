import { useRef, useState } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Block } from '../lib/types'
import { renderBlocks, renderPreviewString, validateBlocks } from '../lib/blocks'
import { uuidV4 } from '../lib/uuid'
import { Alert, Badge, Button, Switch } from './ui'
import { Icon } from './icons'
import { Tooltip } from './Tooltip'

interface KeyedBlock {
  key: string
  block: Block
}

export interface BlockBuilderProps {
  blocks: Block[]
  onChange: (blocks: Block[]) => void
  padWidth: number
  onPadWidthChange: (v: number) => void
  maxNumber: number
  onMaxNumberChange: (v: number) => void
  highlightYear?: boolean
  onDismissHighlight?: () => void
  previewNumber?: number
}

function SortableBlockChip({
  item,
  index,
  highlightYear,
  onUpdate,
  onRemove,
}: {
  item: KeyedBlock
  index: number
  highlightYear?: boolean
  onUpdate: (key: string, patch: Partial<Block>) => void
  onRemove: (key: string) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.key })
  const b = item.block
  const typeLabel = b.type === 'text' ? '文本' : b.type === 'year' ? '年份' : '序号'
  const isHl = highlightYear && b.type === 'year'

  return (
    <div
      ref={setNodeRef}
      data-block-index={index}
      data-block-type={b.type}
      className={isHl ? 'block-chip year-highlight' : 'block-chip'}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--s-2)',
        padding: 'var(--s-2)',
        background: isDragging ? 'var(--primary-soft)' : 'var(--input-bg)',
        opacity: isDragging ? 0.75 : 1,
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 20 : undefined,
      }}
    >
      <Tooltip label="按住拖拽排序，或按空格提起后用方向键移动、空格放下" placement="right" delay={240}>
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={'拖拽块 ' + (index + 1)}
          className="btn btn-ghost btn-sm"
          style={{ cursor: 'grab', padding: '0 var(--s-1)', height: 32 }}
          data-drag-handle={index}
        >
          <Icon name="grip" size={16} />
        </button>
      </Tooltip>

      <Badge kind={b.type === 'number' ? 'primary' : b.type === 'year' ? 'warning' : 'neutral'}>
        {index + 1} · {typeLabel}
      </Badge>

      {b.type === 'text' && (
        <input
          className="input"
          style={{ height: 32, minHeight: 32, fontSize: 13, flex: 1, minWidth: 100 }}
          value={b.value || ''}
          maxLength={100}
          placeholder="输入文字，如：粤公〔 或 〕、号"
          aria-label={'第 ' + (index + 1) + ' 个文本块内容'}
          data-block-input={index}
          onChange={(e) => onUpdate(item.key, { value: e.target.value })}
        />
      )}
      {b.type === 'year' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', flex: 1 }}>
          <input
            className="input"
            style={{ height: 32, minHeight: 32, fontSize: 13, width: 110 }}
            value={b.value || ''}
            maxLength={4}
            placeholder="2024"
            aria-label={'第 ' + (index + 1) + ' 个年份块（4 位数字）'}
            data-block-input={index}
            onChange={(e) => onUpdate(item.key, { value: e.target.value.replace(/[^0-9]/g, '') })}
          />
          {isHl && <span style={{ fontSize: 12, color: 'var(--warning)', fontWeight: 600 }}>请核对年份</span>}
        </div>
      )}
      {b.type === 'number' && (
        <div style={{ flex: 1, fontSize: 13, color: 'var(--primary)', fontWeight: 600 }}>
          自动递增序号（唯一）<span style={{ fontWeight: 400, color: 'var(--fg-muted)', marginLeft: 'var(--s-2)' }}>按模板规则自动填充</span>
        </div>
      )}

      <Button variant="ghost" size="sm" aria-label={'删除第 ' + (index + 1) + ' 块'} onClick={() => onRemove(item.key)} style={{ padding: '0 var(--s-2)' }}>
        <Icon name="x" size={16} />
      </Button>
    </div>
  )
}

export function BlockBuilder({
  blocks,
  onChange,
  padWidth,
  onPadWidthChange,
  maxNumber,
  onMaxNumberChange,
  highlightYear,
  onDismissHighlight,
  previewNumber = 34,
}: BlockBuilderProps) {
  const [sampleNum, setSampleNum] = useState<number>(previewNumber)
  const [padEnabled, setPadEnabled] = useState<boolean>(padWidth > 0)
  const [notice, setNotice] = useState('')

  const keysRef = useRef<string[]>([])
  if (keysRef.current.length !== blocks.length) {
    const next: string[] = []
    for (let i = 0; i < blocks.length; i++) {
      next.push(keysRef.current[i] || uuidV4())
    }
    keysRef.current = next
  }
  const items: KeyedBlock[] = blocks.map((b, i) => ({ key: keysRef.current[i], block: b }))

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const errors = validateBlocks(blocks)
  const numberCount = blocks.filter((b) => b.type === 'number').length
  const effectivePad = padEnabled ? padWidth || 3 : 0
  const sampleRender = renderBlocks(blocks, sampleNum || 34, effectivePad)
  const questionRender = renderPreviewString(blocks, effectivePad > 0 ? '0'.repeat(Math.max(0, effectivePad - 1)) + '?' : '?')

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const fromIdx = items.findIndex((it) => it.key === active.id)
    const toIdx = items.findIndex((it) => it.key === over.id)
    if (fromIdx < 0 || toIdx < 0) return
    keysRef.current = arrayMove(keysRef.current, fromIdx, toIdx)
    onChange(arrayMove(blocks, fromIdx, toIdx))
  }

  const addBlock = (type: 'text' | 'year' | 'number') => {
    setNotice('')
    if (type === 'number' && numberCount >= 1) {
      setNotice('一个模板只能包含一个「序号」块。')
      return
    }
    if (blocks.length >= 50) {
      setNotice('模板块数量不能超过 50 个。')
      return
    }
    keysRef.current.push(uuidV4())
    const next: Block =
      type === 'text'
        ? { type: 'text', value: '' }
        : type === 'year'
        ? { type: 'year', value: String(new Date().getFullYear()) }
        : { type: 'number' }
    onChange([...blocks, next])
  }

  const removeBlock = (key: string) => {
    const idx = items.findIndex((it) => it.key === key)
    if (idx < 0) return
    keysRef.current.splice(idx, 1)
    onChange(blocks.filter((_, i) => i !== idx))
  }

  const updateBlock = (key: string, patch: Partial<Block>) => {
    const idx = items.findIndex((it) => it.key === key)
    if (idx < 0) return
    onChange(blocks.map((b, i) => (i === idx ? { ...b, ...patch } : b)))
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--s-2)', marginBottom: 'var(--s-3)' }}>
        <div style={{ display: 'flex', gap: 'var(--s-2)', flexWrap: 'wrap' }}>
          <Button size="sm" variant="secondary" onClick={() => addBlock('text')} icon={<Icon name="plus" size={16} />} data-testid="add-text-block">
            文本块
          </Button>
          <Button size="sm" variant="secondary" onClick={() => addBlock('year')} icon={<Icon name="plus" size={16} />} data-testid="add-year-block">
            年份块
          </Button>
          <Button size="sm" variant="secondary" onClick={() => addBlock('number')} icon={<Icon name="plus" size={16} />} disabled={numberCount >= 1} data-testid="add-number-block">
            序号块
          </Button>
        </div>
        <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>拖拽左侧手柄调整顺序 · 支持键盘空格+方向键 · 共 {blocks.length}/50 块</span>
      </div>

      {highlightYear && (
        <div style={{ marginBottom: 'var(--s-2)' }}>
          <Alert tone="warning" title="克隆模板年份核对">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--s-2)' }}>
              <span>年份块已高亮标记，跨年使用前请修改静态年份值（例如改为新年份），确认无误后保存。</span>
              {onDismissHighlight && (
                <Button size="sm" variant="ghost" onClick={onDismissHighlight}>知道了</Button>
              )}
            </div>
          </Alert>
        </div>
      )}

      {notice && (
        <div style={{ margin: 'var(--s-2) 0' }}>
          <Alert tone="warning">{notice}</Alert>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={items.map((it) => it.key)} strategy={verticalListSortingStrategy}>
          <div className="builder-canvas" style={{ padding: 'var(--s-3)' }} data-testid="block-list">
            {items.length === 0 ? (
              <div style={{ padding: 'var(--s-4)', textAlign: 'center', fontSize: 13, color: 'var(--fg-muted)' }}>
                暂无块。点击上方按钮添加文本、年份或序号块（例如：粤公〔 + 2024 + 〕 + 序号 + 号）。
              </div>
            ) : (
              items.map((it, idx) => (
                <SortableBlockChip
                  key={it.key}
                  item={it}
                  index={idx}
                  highlightYear={highlightYear}
                  onUpdate={updateBlock}
                  onRemove={removeBlock}
                />
              ))
            )}
          </div>
        </SortableContext>
      </DndContext>

      <div className="builder-pair-grid" style={{ marginTop: 'var(--s-4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', flexWrap: 'wrap', height: 32 }}>
          <Switch
            checked={padEnabled}
            label="序号补零"
            onChange={(v) => {
              setPadEnabled(v)
              onPadWidthChange(v ? padWidth || 3 : 0)
            }}
          />
          {padEnabled && (
            <input
              type="number"
              className="input"
              min={1}
              max={20}
              value={padWidth || 3}
              aria-label="补零位数"
              onChange={(e) => {
                const n = Number(e.target.value)
                onPadWidthChange(Math.max(1, Math.min(20, isNaN(n) ? 3 : n)))
              }}
              style={{ width: 88, minHeight: 32, height: 32 }}
            />
          )}
          {padEnabled && <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>位（1–20）</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-2)', height: 32 }}>
          <span style={{ fontSize: 13, color: 'var(--fg)', whiteSpace: 'nowrap', lineHeight: '20px' }}>序号上限</span>
          <input
            type="number"
            className="input"
            min={0}
            value={maxNumber}
            aria-label="序号上限（0 为不限）"
            onChange={(e) => {
              const n = Number(e.target.value)
              onMaxNumberChange(Math.max(0, isNaN(n) ? 0 : Math.floor(n)))
            }}
            style={{ width: 110, minHeight: 32, height: 32 }}
          />
          <span style={{ fontSize: 12, color: 'var(--fg-muted)' }}>0 表示不限</span>
        </div>
      </div>

      <div className="inner-surface" style={{ marginTop: 'var(--s-4)', padding: 'var(--s-4)', borderColor: 'var(--line-strong)' }} data-testid="builder-preview">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--s-2)' }}>
          <span style={{ fontSize: 12, color: 'var(--fg-muted)', fontWeight: 600 }}>实时渲染预览（预览序号可调整）</span>
          <label style={{ fontSize: 12, color: 'var(--fg-muted)', display: 'flex', alignItems: 'center', gap: 'var(--s-2)' }}>
            示例序号
            <input
              type="number"
              className="input"
              min={1}
              value={sampleNum}
              aria-label="示例序号"
              onChange={(e) => setSampleNum(Math.max(1, Number(e.target.value) || 1))}
              style={{ width: 84, minHeight: 32, height: 32, padding: '0 var(--s-2)' }}
            />
          </label>
        </div>
        <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--primary)', marginTop: 'var(--s-2)', wordBreak: 'break-all' }} data-testid="builder-preview-text">{sampleRender}</div>
        <div style={{ fontSize: 12, color: 'var(--fg-muted)', marginTop: 'var(--s-1)' }}>占位示意：{questionRender}</div>
        {errors.length > 0 ? (
          <ul style={{ margin: 'var(--s-2) 0 0', paddingLeft: 'var(--s-5)', color: 'var(--danger)', fontSize: 12 }}>
            {errors.map((er, i) => (
              <li key={i}>{er}</li>
            ))}
          </ul>
        ) : (
          <div style={{ marginTop: 'var(--s-2)', fontSize: 12, color: 'var(--success)', fontWeight: 600 }}>✓ 格式校验通过</div>
        )}
      </div>
    </div>
  )
}
