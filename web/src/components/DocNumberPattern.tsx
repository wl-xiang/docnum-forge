import type { CSSProperties } from 'react'
import type { Block } from '../lib/types'

/**
 * 文号格式预览：序号位统一显示为带外框的大写 X（类 Markdown 行内代码），
 * 文本块与年份块按原样拼接，顺序与模板块顺序一致。
 */
export function DocNumberPattern({
  blocks,
  className,
  style,
}: {
  blocks: Block[]
  className?: string
  style?: CSSProperties
}) {
  return (
    <span className={className} style={style}>
      {blocks.map((b, i) =>
        b.type === 'number' ? (
          <span key={i} className="seq-placeholder" title="文号序号占位符">
            X
          </span>
        ) : (
          <span key={i}>{b.value || ''}</span>
        )
      )}
    </span>
  )
}
