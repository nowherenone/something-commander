/**
 * Soft line wrapping for the virtualized text view (viewer, quick view).
 *
 * The view draws fixed-height rows, so wrapping happens here, in columns of a
 * monospace font, not in CSS: each logical line becomes one or more visual
 * rows, each a [start, end) slice of the original string. Tabs advance to the
 * next tab stop counted from the start of the ROW (CSS restarts tab stops on
 * every row box too), wide East Asian characters and emoji take two columns.
 */

export const TAB_SIZE = 4

/** Visual rows: row i shows lines[line[i]].slice(start[i], end[i]). */
export interface WrapRows {
  line: Int32Array
  start: Int32Array
  end: Int32Array
  /** firstRow[l] = index of the first row of logical line l. */
  firstRow: Int32Array
  count: number
}

/** Columns a code point takes in a monospace font (0, 1 or 2). */
export function charCols(cp: number): number {
  if (cp < 0x300) return 1
  if (
    (cp >= 0x300 && cp <= 0x36f) || // combining diacritics
    cp === 0x200b || cp === 0x200c || cp === 0x200d || // zero-width space / joiners
    (cp >= 0xfe00 && cp <= 0xfe0f) || // variation selectors
    (cp >= 0x1f3fb && cp <= 0x1f3ff) // skin-tone modifiers
  ) {
    return 0
  }
  if (cp < 0x1100) return 1
  if (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK radicals, punctuation
    (cp >= 0x3041 && cp <= 0x33ff) || // Kana, CJK compatibility
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK unified
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
    (cp >= 0xfe30 && cp <= 0xfe4f) || // CJK compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // full-width forms
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) || // emoji & pictographs
    (cp >= 0x20000 && cp <= 0x3fffd) // CJK ext B+
  ) {
    return 2
  }
  return 1
}

/** Code point at i (surrogate pairs joined) and its UTF-16 length. */
function codePointAt(line: string, i: number): [number, number] {
  const code = line.charCodeAt(i)
  if (code >= 0xd800 && code <= 0xdbff && i + 1 < line.length) {
    const lo = line.charCodeAt(i + 1)
    if (lo >= 0xdc00 && lo <= 0xdfff) return [((code - 0xd800) << 10) + (lo - 0xdc00) + 0x10000, 2]
  }
  return [code, 1]
}

/** Columns line[from, to) takes when a row starts at `from`. */
function measure(line: string, from: number, to: number, tabSize: number): number {
  let col = 0
  let joined = false
  for (let j = from; j < to; ) {
    const [cp, len] = codePointAt(line, j)
    col += cp === 9 ? tabSize - (col % tabSize) : joined ? 0 : charCols(cp)
    joined = cp === 0x200d // an emoji after a joiner is drawn into the one before
    j += len
  }
  return col
}

/**
 * Split one line into rows of at most `cols` columns. Breaks after the last
 * space of a row when there is one in its second half (word wrap), otherwise
 * mid-word. Returns the row END offsets (the last one is line.length).
 */
export function wrapLine(line: string, cols: number, tabSize = TAB_SIZE): number[] {
  const ends: number[] = []
  const n = line.length
  let rowStart = 0
  let col = 0
  let lastBreak = -1 // offset just after the last space in this row
  let joined = false
  let i = 0
  while (i < n) {
    const [cp, len] = codePointAt(line, i)
    const w = cp === 9 ? tabSize - (col % tabSize) : joined ? 0 : charCols(cp)
    joined = cp === 0x200d
    if (col + w > cols && i > rowStart) {
      const brk = lastBreak > rowStart && lastBreak - rowStart >= cols / 2 ? lastBreak : i
      ends.push(brk)
      rowStart = brk
      lastBreak = -1
      // Re-measure the carried-over part, from the new row start up to i.
      col = measure(line, rowStart, i, tabSize)
      continue
    }
    col += w
    i += len
    if (cp === 32 || cp === 9) lastBreak = i
  }
  ends.push(n)
  return ends
}

/** Rows for every line; `cols` <= 0 means no wrapping (one row per line). */
export function buildRows(lines: readonly string[], cols: number, tabSize = TAB_SIZE): WrapRows {
  const nLines = lines.length
  const firstRow = new Int32Array(nLines + 1)
  // First pass: count rows (most lines are short and need no scan).
  const perLine: (number[] | null)[] = new Array(nLines)
  let count = 0
  for (let l = 0; l < nLines; l++) {
    const s = lines[l]
    firstRow[l] = count
    // A string of k UTF-16 units is at most 2k columns wide, tabs aside.
    if (cols <= 0 || (s.length * 2 <= cols && s.indexOf('\t') < 0)) {
      perLine[l] = null
      count += 1
    } else {
      const ends = wrapLine(s, cols, tabSize)
      perLine[l] = ends.length > 1 ? ends : null
      count += ends.length
    }
  }
  firstRow[nLines] = count
  const line = new Int32Array(count)
  const start = new Int32Array(count)
  const end = new Int32Array(count)
  let r = 0
  for (let l = 0; l < nLines; l++) {
    const ends = perLine[l]
    if (!ends) {
      line[r] = l
      start[r] = 0
      end[r] = lines[l].length
      r++
      continue
    }
    let s = 0
    for (const e of ends) {
      line[r] = l
      start[r] = s
      end[r] = e
      s = e
      r++
    }
  }
  return { line, start, end, firstRow, count }
}

/** A position in the text: logical line and UTF-16 offset in it. */
export interface TextPos {
  line: number
  offset: number
}

export function comparePos(a: TextPos, b: TextPos): number {
  return a.line - b.line || a.offset - b.offset
}

/** The text between two positions (in either order), lines joined by \n. */
export function textBetween(lines: readonly string[], a: TextPos, b: TextPos): string {
  const [from, to] = comparePos(a, b) <= 0 ? [a, b] : [b, a]
  if (from.line === to.line) return (lines[from.line] ?? '').slice(from.offset, to.offset)
  const parts: string[] = [(lines[from.line] ?? '').slice(from.offset)]
  for (let l = from.line + 1; l < to.line; l++) parts.push(lines[l] ?? '')
  parts.push((lines[to.line] ?? '').slice(0, to.offset))
  return parts.join('\n')
}
