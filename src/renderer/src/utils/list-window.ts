/**
 * Windowing math for the virtualized file list. Pure, so the behavior the
 * keyboard relies on (cursor always visible, bounded DOM) is unit-testable.
 */

/** Rows rendered above and below the visible window. */
export const LIST_OVERSCAN = 8

/** Viewport height assumed before the list has been measured (and in tests). */
export const FALLBACK_VIEWPORT = 800

export interface ListWindow {
  /** First rendered index (inclusive). */
  start: number
  /** Last rendered index (exclusive). */
  end: number
}

export function computeWindow(
  count: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = LIST_OVERSCAN
): ListWindow {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 }
  const viewport = viewportHeight > 0 ? viewportHeight : FALLBACK_VIEWPORT
  const maxScroll = Math.max(0, count * rowHeight - viewport)
  const top = Math.min(Math.max(0, scrollTop), maxScroll)
  const first = Math.floor(top / rowHeight)
  const visible = Math.ceil(viewport / rowHeight) + 1
  const start = Math.max(0, first - overscan)
  const end = Math.min(count, first + visible + overscan)
  return { start, end }
}

/**
 * The scrollTop that brings row `index` fully into view with the least
 * movement ("nearest"), or the current scrollTop when it already is.
 */
export function scrollTopForIndex(
  index: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number
): number {
  if (index < 0 || rowHeight <= 0) return scrollTop
  const viewport = viewportHeight > 0 ? viewportHeight : FALLBACK_VIEWPORT
  const top = index * rowHeight
  const bottom = top + rowHeight
  if (top < scrollTop) return top
  if (bottom > scrollTop + viewport) return Math.max(0, bottom - viewport)
  return scrollTop
}

/**
 * Name / Ext columns for a list row. A leading-dot name with no other dot
 * (".bashrc") is all name: it has no extension to repeat in the Ext column.
 */
export function splitNameForList(entry: {
  name: string
  isContainer?: boolean
  meta?: Record<string, unknown>
}): { name: string; ext: string } {
  if (entry.isContainer) return { name: entry.name, ext: '' }
  const dot = entry.name.lastIndexOf('.')
  if (dot <= 0 || dot === entry.name.length - 1) return { name: entry.name, ext: '' }
  const fromMeta = entry.meta?.extension
  const ext =
    typeof fromMeta === 'string' && fromMeta ? fromMeta.replace(/^\./, '') : entry.name.slice(dot + 1)
  return { name: entry.name.slice(0, dot), ext }
}
