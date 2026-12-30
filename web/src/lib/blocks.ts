import type { Block } from './types'

function runeLen(s: string): number {
  // Approximate UTF-16 code points count (surrogate pairs counted as 1) without spread semantics surprises.
  return Array.from(s).length
}

export function validateBlocks(blocks: Block[]): string[] {
  const errs: string[] = []
  if (blocks.length < 1 || blocks.length > 50) {
    errs.push('模板块数量必须在 1–50 之间，当前为 ' + blocks.length + ' 个。')
  }
  let numberCount = 0
  let textAll = ''
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.type === 'text') {
      const v = b.value || ''
      if (runeLen(v) > 100) {
        errs.push('第 ' + (i + 1) + ' 个文本块长度不能超过 100 字符（当前 ' + runeLen(v) + ' 字符）。')
      }
      textAll += v
    } else if (b.type === 'year') {
      if (!/^\d{4}$/.test(b.value || '')) {
        errs.push('第 ' + (i + 1) + ' 个年份块必须是 4 位数字，当前为「' + (b.value || '') + '」。')
      }
    } else if (b.type === 'number') {
      numberCount++
    } else {
      errs.push('第 ' + (i + 1) + ' 个块类型「' + String(b.type) + '」不合法（仅支持 text、year、number）。')
    }
  }
  if (numberCount !== 1) {
    errs.push('模板中必须有且只有一个「序号」块，当前有 ' + numberCount + ' 个。')
  }
  if (textAll.trim() === '') {
    errs.push('模板至少需要包含一个非空文本块，不能只由序号组成。')
  }
  return errs
}

export function padNumber(num: number | string, padWidth: number): string {
  const s = String(num)
  if (padWidth <= 0 || s.length >= padWidth) return s
  let pad = ''
  for (let i = s.length; i < padWidth; i++) pad += '0'
  return pad + s
}

export function renderBlocks(blocks: Block[], num: number, padWidth: number): string {
  let out = ''
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.type === 'text' || b.type === 'year') {
      out += b.value || ''
    } else if (b.type === 'number') {
      out += padNumber(num, padWidth)
    }
  }
  return out
}

export function renderPreviewString(blocks: Block[], placeholder: string): string {
  let out = ''
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    out += b.type === 'number' ? placeholder : b.value || ''
  }
  return out
}
