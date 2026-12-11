/**
 * Helpers for the plain <textarea> editor: where a text offset is (line /
 * column), where line N starts, and scrolling an offset into view — a
 * textarea will not scroll to a selection it was given while unfocused.
 */

/** 1-based line and column of `offset` in `text`. */
export function lineColAt(text: string, offset: number): { line: number; col: number } {
  let line = 1
  let lineStart = 0
  const end = Math.min(offset, text.length)
  for (let i = text.indexOf('\n'); i >= 0 && i < end; i = text.indexOf('\n', i + 1)) {
    line++
    lineStart = i + 1
  }
  // Columns count characters, not UTF-16 units (an emoji is one column).
  let col = 1
  for (let i = lineStart; i < end; i++) {
    const c = text.charCodeAt(i)
    if (c < 0xdc00 || c > 0xdfff) col++
  }
  return { line, col }
}

/** Offset where 1-based line `line` starts (clamped to the last line). */
export function offsetOfLine(text: string, line: number): number {
  let offset = 0
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf('\n', offset)
    if (nl < 0) return offset
    offset = nl + 1
  }
  return offset
}

/** Every match of `needle` (case-insensitive): start offsets. */
export function findAll(text: string, needle: string): number[] {
  if (!needle) return []
  const hay = text.toLowerCase()
  const n = needle.toLowerCase()
  const out: number[] = []
  for (let i = hay.indexOf(n); i >= 0; i = hay.indexOf(n, i + Math.max(1, n.length))) out.push(i)
  return out
}

/** Scroll the textarea so `offset` sits about a third of the way down. */
export function scrollTextareaTo(ta: HTMLTextAreaElement, offset: number): void {
  const cs = getComputedStyle(ta)
  const clone = document.createElement('textarea')
  const copy = [
    'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'whiteSpace', 'wordBreak', 'overflowWrap'
  ] as const
  for (const k of copy) clone.style[k] = cs[k]
  clone.setAttribute('wrap', ta.getAttribute('wrap') ?? 'soft')
  Object.assign(clone.style, {
    position: 'absolute',
    visibility: 'hidden',
    left: '-9999px',
    top: '0',
    height: '0',
    border: '0',
    boxSizing: 'border-box',
    overflow: 'hidden',
    width: `${ta.clientWidth}px`
  })
  // Text up to the start of the target line: its height is where the line begins.
  const before = ta.value.slice(0, offset)
  const lineStart = before.lastIndexOf('\n') + 1
  clone.value = before
  document.body.appendChild(clone)
  const y = clone.scrollHeight - Number.parseFloat(cs.paddingBottom || '0')
  document.body.removeChild(clone)
  const lineH = Number.parseFloat(cs.lineHeight) || 20
  ta.scrollTop = Math.max(0, y - lineH - ta.clientHeight / 3)

  // Without wrapping the line may run off to the right.
  if (ta.getAttribute('wrap') === 'off') {
    const canvas = document.createElement('canvas').getContext('2d')
    if (canvas) {
      canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      const prefix = ta.value.slice(lineStart, offset).replace(/\t/g, ' '.repeat(Number(cs.tabSize) || 4))
      const x = canvas.measureText(prefix).width
      const pad = Number.parseFloat(cs.paddingLeft || '0')
      ta.scrollLeft = x + pad > ta.clientWidth * 0.8 ? x - ta.clientWidth / 2 : 0
    }
  }
}
