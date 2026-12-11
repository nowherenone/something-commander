import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import styles from '../styles/file-content.module.css'
import { buildRows, comparePos, textBetween, type TextPos, type WrapRows } from '../utils/text-wrap'

const DEFAULT_LINE_HEIGHT = 18
/** DOM event a host without the api ref (quick view) sends for Ctrl+A. */
export const TEXT_VIEW_SELECT_ALL = 'textview-selectall'
const DEFAULT_VISIBLE_BUFFER = 50

/** What a host page can ask of the view (search, copy, select all). */
export interface FileContentApi {
  /** Scroll so logical line `line` (0-based) sits a third of the way down. */
  scrollToLine: (line: number) => void
  /** Scroll so the text at (line, offset) is in view, sideways too. */
  scrollToPos: (pos: TextPos) => void
  /** The logical line at the top of the view. */
  firstVisibleLine: () => number
  /** Select every loaded line (Ctrl+A). */
  selectAll: () => void
  /** The selected text, or '' when nothing in the view is selected. */
  selectedText: () => string
}

interface FileContentViewProps {
  lines: string[]
  /** Estimated total line count (may exceed lines.length while loading) */
  totalLines?: number
  /** Matches of this text are marked (case-insensitive). */
  searchText?: string
  /** The match the host stepped to: drawn stronger than the others. */
  currentMatch?: TextPos | null
  showLineNumbers?: boolean
  lineHeight?: number
  visibleBuffer?: number
  /** Soft-wrap long lines to the width of the view. */
  wrap?: boolean
  /** Called when the user scrolls within `loadAheadLines` of the end of loaded content */
  onNearEnd?: () => void
  loadAheadLines?: number
  /** Optional ref to the scrollable container (for external keyboard scrolling etc.) */
  scrollRef?: React.RefObject<HTMLDivElement | null>
  apiRef?: React.MutableRefObject<FileContentApi | null>
}

/** The logical position of a DOM boundary point, when it sits in a text row. */
function posOfBoundary(node: Node, offset: number): TextPos | null {
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
  const span = el?.closest?.('[data-line]') as HTMLElement | null
  if (!span) return null
  // Rows hold several text nodes when matches are marked: measure the text
  // from the start of the row up to the boundary.
  const r = document.createRange()
  r.setStart(span, 0)
  try {
    r.setEnd(node, offset)
  } catch {
    return null
  }
  return { line: Number(span.dataset.line), offset: Number(span.dataset.start) + r.toString().length }
}

/** The visual row that holds (line, offset). */
function rowOfPos(rows: WrapRows, pos: TextPos): number {
  if (pos.line >= rows.firstRow.length - 1) return Math.max(0, rows.count - 1)
  const first = rows.firstRow[pos.line]
  const last = rows.firstRow[pos.line + 1] - 1
  for (let r = first; r < last; r++) if (pos.offset < rows.end[r]) return r
  return last
}

/** One row's text with every match of `needle` wrapped in <mark>. */
function markMatches(
  line: string,
  start: number,
  end: number,
  needle: string,
  current: TextPos | null | undefined,
  lineNo: number
): React.ReactNode {
  const text = line.slice(start, end)
  if (!needle) return text
  const lower = line.toLowerCase()
  const out: React.ReactNode[] = []
  let at = start
  // A match may begin on the previous row and end on this one.
  let i = lower.indexOf(needle, Math.max(0, start - needle.length + 1))
  while (i >= 0 && i < end) {
    const mStart = Math.max(i, start)
    const mEnd = Math.min(i + needle.length, end)
    if (mStart > at) out.push(line.slice(at, mStart))
    const isCurrent = !!current && current.line === lineNo && current.offset === i
    out.push(
      <mark key={i} className={isCurrent ? styles.matchCurrent : styles.match}>
        {line.slice(mStart, mEnd)}
      </mark>
    )
    at = mEnd
    i = lower.indexOf(needle, i + Math.max(1, needle.length))
  }
  if (at < end) out.push(line.slice(at, end))
  return out
}

export function FileContentView({
  lines,
  totalLines,
  searchText,
  currentMatch,
  showLineNumbers = false,
  lineHeight = DEFAULT_LINE_HEIGHT,
  visibleBuffer = DEFAULT_VISIBLE_BUFFER,
  wrap = false,
  onNearEnd,
  loadAheadLines = 300,
  scrollRef,
  apiRef
}: FileContentViewProps): React.JSX.Element {
  const internalContainerRef = useRef<HTMLDivElement>(null)
  const containerRef = scrollRef || internalContainerRef
  const sliceRef = useRef<HTMLDivElement>(null)
  const probeTextRef = useRef<HTMLSpanElement>(null)
  const probeCharsRef = useRef<HTMLSpanElement>(null)
  const charWidthRef = useRef(7)
  const textLeftRef = useRef(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(600)
  const [cols, setCols] = useState(0)

  // Width of the text column in characters (wrap mode), re-measured on resize.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = (): void => {
      setViewportHeight(el.clientHeight || 600)
      const text = probeTextRef.current
      const chars = probeCharsRef.current
      if (!text || !chars) return
      const charW = chars.getBoundingClientRect().width / 100
      const box = text.getBoundingClientRect()
      textLeftRef.current = box.left - el.getBoundingClientRect().left
      if (charW > 0) charWidthRef.current = charW
      if (charW > 0 && box.width > 0) setCols(Math.max(8, Math.floor(box.width / charW)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [containerRef, showLineNumbers])

  const rows = useMemo(() => buildRows(lines, wrap ? cols : 0), [lines, wrap, cols])
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const linesRef = useRef(lines)
  linesRef.current = lines

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop)
  }, [])

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement
    ) {
      return
    }

    const el = containerRef.current
    if (!el) return

    const lh = lineHeight
    const vh = el.clientHeight || 400
    let delta = 0

    switch (e.key) {
      case 'ArrowDown':
        delta = lh
        break
      case 'ArrowUp':
        delta = -lh
        break
      case 'PageDown':
        delta = vh * 0.85
        break
      case 'PageUp':
        delta = -vh * 0.85
        break
      case 'Home':
        el.scrollTop = 0
        e.preventDefault()
        return
      case 'End':
        el.scrollTop = el.scrollHeight
        e.preventDefault()
        return
      default:
        return
    }

    if (delta !== 0) {
      e.preventDefault()
      el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + delta))
    }
  }, [lineHeight, containerRef])

  // Reset scroll when content changes (new file)
  const prevFirstLine = useRef(lines[0])
  useEffect(() => {
    if (lines[0] !== prevFirstLine.current) {
      prevFirstLine.current = lines[0]
      setScrollTop(0)
      if (containerRef.current) containerRef.current.scrollTop = 0
    }
  }, [lines, containerRef])

  // Turning wrap on / off or resizing keeps the same logical line on top.
  const topLineRef = useRef(0)
  const layoutKey = wrap ? cols : 0
  const prevLayoutKey = useRef(layoutKey)
  useLayoutEffect(() => {
    if (prevLayoutKey.current === layoutKey) return
    prevLayoutKey.current = layoutKey
    const el = containerRef.current
    const line = topLineRef.current
    if (!el || line >= rows.firstRow.length - 1) return
    const top = rows.firstRow[line] * lineHeight
    el.scrollTop = top
    setScrollTop(top)
  }, [layoutKey, rows, lineHeight, containerRef])

  const startRow = Math.max(0, Math.floor(scrollTop / lineHeight) - visibleBuffer)
  const endRow = Math.min(rows.count, Math.ceil((scrollTop + viewportHeight) / lineHeight) + visibleBuffer)
  const topRow = Math.min(rows.count - 1, Math.floor(scrollTop / lineHeight))
  topLineRef.current = topRow >= 0 ? rows.line[topRow] : 0

  useEffect(() => {
    if (!onNearEnd) return
    const lastVisibleLine = endRow > 0 ? rows.line[endRow - 1] : 0
    if (lastVisibleLine >= lines.length - loadAheadLines) {
      onNearEnd()
    }
  }, [endRow, rows, lines.length, onNearEnd, loadAheadLines])

  // ── Selection, in logical positions ──
  // Rows are virtualized, and Ctrl+A must mean the whole file, not the rows
  // on screen. So the selection is remembered as (line, offset) pairs and
  // copy builds the text from the lines, not from the DOM. The row where a
  // drag started stays on the page while it is off screen ("pinned"), so the
  // browser's own selection keeps its start when the drag scrolls far away.
  const selRef = useRef<{ anchor: TextPos; focus: TextPos } | null>(null)
  const allSelectedRef = useRef(false)
  const [pinned, setPinned] = useState<TextPos | null>(null)

  const viewOwnsSelection = useCallback((): boolean => {
    if (allSelectedRef.current) return true
    const container = containerRef.current
    const sel = document.getSelection()
    if (!container || !sel || sel.isCollapsed) return false
    return (
      (!!sel.anchorNode && container.contains(sel.anchorNode)) ||
      (!!sel.focusNode && container.contains(sel.focusNode))
    )
  }, [containerRef])

  useEffect(() => {
    const onSelectionChange = (): void => {
      const container = containerRef.current
      const sel = document.getSelection()
      if (!container || !sel || sel.rangeCount === 0) return
      if (sel.isCollapsed) {
        selRef.current = null
        allSelectedRef.current = false
        // A press in the text (the start of a drag) keeps its row on the page.
        const caret = sel.anchorNode && container.contains(sel.anchorNode)
          ? posOfBoundary(sel.anchorNode, sel.anchorOffset)
          : null
        if (caret) setPinned((p) => (p && comparePos(p, caret) === 0 ? p : caret))
        return
      }
      if (!sel.anchorNode || !sel.focusNode) return
      const inView = container.contains(sel.anchorNode) || container.contains(sel.focusNode)
      if (!inView) {
        if (!allSelectedRef.current) selRef.current = null
        return
      }
      if (allSelectedRef.current) return
      const prev = selRef.current
      const anchor = posOfBoundary(sel.anchorNode, sel.anchorOffset) ?? prev?.anchor ?? null
      const focus = posOfBoundary(sel.focusNode, sel.focusOffset) ?? prev?.focus ?? null
      if (anchor && focus) {
        selRef.current = { anchor, focus }
        setPinned((p) => (p && comparePos(p, anchor) === 0 ? p : anchor))
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [containerRef])

  const selectedText = useCallback((): string => {
    if (!viewOwnsSelection()) return ''
    const all = linesRef.current
    if (allSelectedRef.current) return all.join('\n')
    const s = selRef.current
    if (!s || comparePos(s.anchor, s.focus) === 0) return ''
    return textBetween(all, s.anchor, s.focus)
  }, [viewOwnsSelection])

  // Copy (Ctrl+C, or the right-click Copy) takes the remembered selection.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent): void => {
      if (!e.clipboardData || !viewOwnsSelection()) return
      const text = selectedText()
      if (!text) return
      e.clipboardData.setData('text/plain', text)
      e.preventDefault()
    }
    document.addEventListener('copy', onCopy)
    return () => document.removeEventListener('copy', onCopy)
  }, [viewOwnsSelection, selectedText])

  const selectAll = useCallback(() => {
    const slice = sliceRef.current
    const sel = document.getSelection()
    if (slice && sel) {
      const range = document.createRange()
      range.selectNodeContents(slice)
      sel.removeAllRanges()
      sel.addRange(range)
    }
    allSelectedRef.current = true
    selRef.current = null
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    el.addEventListener(TEXT_VIEW_SELECT_ALL, selectAll)
    return () => el.removeEventListener(TEXT_VIEW_SELECT_ALL, selectAll)
  }, [containerRef, selectAll])

  // Rows scrolled in after Ctrl+A are drawn selected too.
  useLayoutEffect(() => {
    if (!allSelectedRef.current) return
    const slice = sliceRef.current
    const sel = document.getSelection()
    if (!slice || !sel) return
    const range = document.createRange()
    range.selectNodeContents(slice)
    sel.removeAllRanges()
    sel.addRange(range)
  })

  /** Triple-click selects the whole logical line, not one wrapped row. */
  const selectLine = useCallback((line: number) => {
    const slice = sliceRef.current
    const sel = document.getSelection()
    const r = rowsRef.current
    if (!slice || !sel || line >= r.firstRow.length - 1) return
    const spans = slice.querySelectorAll<HTMLElement>(`[data-line="${line}"]`)
    const text = linesRef.current[line] ?? ''
    if (spans.length > 0) {
      const range = document.createRange()
      range.setStart(spans[0], 0)
      range.setEnd(spans[spans.length - 1], spans[spans.length - 1].childNodes.length)
      sel.removeAllRanges()
      sel.addRange(range)
    }
    selRef.current = { anchor: { line, offset: 0 }, focus: { line, offset: text.length } }
  }, [])

  useEffect(() => {
    if (!apiRef) return
    const scrollRowIntoView = (row: number): void => {
      const el = containerRef.current
      if (!el) return
      const top = row * lineHeight - Math.max(0, (el.clientHeight || 600) / 3)
      el.scrollTop = Math.max(0, top)
    }
    apiRef.current = {
      scrollToLine: (line: number) => {
        const r = rowsRef.current
        scrollRowIntoView(line < r.firstRow.length ? r.firstRow[Math.max(0, line)] : line)
      },
      scrollToPos: (pos: TextPos) => {
        const r = rowsRef.current
        const row = rowOfPos(r, pos)
        scrollRowIntoView(row)
        const el = containerRef.current
        if (!el) return
        // Sideways, when the line is not wrapped: bring the column into view.
        const x = textLeftRef.current + (pos.offset - r.start[row]) * charWidthRef.current
        if (x < el.scrollLeft + textLeftRef.current || x > el.scrollLeft + el.clientWidth - 40) {
          el.scrollLeft = Math.max(0, x - el.clientWidth / 3)
        }
      },
      firstVisibleLine: () => topLineRef.current,
      selectAll,
      selectedText
    }
    return () => {
      apiRef.current = null
    }
  }, [apiRef, containerRef, lineHeight, selectAll, selectedText])

  const loadedRows = rows.count
  const total = loadedRows + Math.max(0, (totalLines ?? lines.length) - lines.length)
  const needle = searchText ? searchText.toLowerCase() : ''

  // The rows on the page: the window around the view, plus the pinned row.
  const rowIds: number[] = []
  const pinnedRow = pinned ? rowOfPos(rows, pinned) : -1
  if (pinnedRow >= 0 && pinnedRow < startRow) rowIds.push(pinnedRow)
  for (let r = startRow; r < endRow; r++) rowIds.push(r)
  if (pinnedRow >= endRow && pinnedRow < rows.count) rowIds.push(pinnedRow)

  const rowEls = rowIds.map((r) => {
    const l = rows.line[r]
    const s = rows.start[r]
    const text = lines[l] ?? ''
    return (
      <div key={r} className={styles.line} style={{ top: r * lineHeight, height: lineHeight }}>
        {showLineNumbers && (
          <span className={styles.lineNumber} aria-hidden="true">
            {s === 0 ? l + 1 : ''}
          </span>
        )}
        <span className={styles.lineText} data-line={l} data-start={s}>
          {markMatches(text, s, rows.end[r], needle, currentMatch, l)}
        </span>
      </div>
    )
  })

  return (
    <div
      ref={containerRef}
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
      onMouseDown={(e) => {
        allSelectedRef.current = false
        // A new drag (not Shift+click, which extends) starts a new selection.
        if (!e.shiftKey && e.button === 0) {
          selRef.current = null
          setPinned(null)
        }
      }}
      onClick={(e) => {
        if (e.detail !== 3) return
        const span = (e.target as Element).closest?.('[data-line]') as HTMLElement | null
        if (span) selectLine(Number(span.dataset.line))
      }}
      tabIndex={0}
      className={`${styles.container} ${wrap ? styles.wrap : ''}`}
      data-text-view
      data-wrap={wrap ? 'on' : 'off'}
    >
      {/* Invisible row used to measure the text column (characters per row). */}
      <div className={`${styles.slice} ${styles.probe}`} aria-hidden="true">
        <div className={styles.probeLine}>
          {showLineNumbers && <span className={styles.lineNumber}>0</span>}
          <span ref={probeTextRef} className={styles.lineText} style={{ flex: 1, minWidth: 0 }}>
            <span ref={probeCharsRef} className={styles.probeChars} />
          </span>
        </div>
      </div>
      <div className={styles.spacer} style={{ height: total * lineHeight }}>
        <div ref={sliceRef} className={styles.slice} style={{ lineHeight: `${lineHeight}px` }}>
          {rowEls}
        </div>
      </div>
    </div>
  )
}
