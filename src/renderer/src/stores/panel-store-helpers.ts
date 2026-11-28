import type { ColumnDefinition, Entry, ReadDirectoryResult } from '@shared/types'
import { sortEntries, type SortConfig } from '../utils/sort'

/**
 * Pure transformation from a plugin's `ReadDirectoryResult` into the fields
 * a panel tab needs to render. All three navigation entry points (`navigate`,
 * `navigateWithPlugin`, `refresh`) go through this helper so they share the
 * hidden-filter, sort, and cursor-restore pipeline.
 */
export interface BuiltDirView {
  entries: Entry[]
  cursorIndex: number
  parentId: string | null
  extraColumns: ColumnDefinition[]
}

/**
 * Find an entry by id in the sorted list using exact match first, then a
 * case-insensitive fallback for cross-platform paths (Windows drive letters).
 */
export function findEntryIndexById(entries: Entry[], id: string): number {
  const exact = entries.findIndex((e) => e.id === id)
  if (exact >= 0) return exact
  const lower = id.toLowerCase()
  return entries.findIndex((e) => e.id.toLowerCase() === lower)
}

export function findEntryIndexByName(entries: Entry[], name: string): number {
  return entries.findIndex((e) => e.name === name)
}

/**
 * Whether location id `ancestor` is `location` itself or a folder above it.
 * Works for every id grammar the panels use: "/a/b", "C:\a\b", archive ids
 * "/x/p.zip::dir/" (a folder inside ends with "/") and the archive file
 * "/x/p.zip" in front of its "::".
 */
export function isSelfOrAncestorLocation(ancestor: string, location: string): boolean {
  if (!ancestor) return false
  if (ancestor === location) return true
  if (!location.startsWith(ancestor)) return false
  if (/[\\/]$|::$/.test(ancestor)) return true
  return /^([\\/]|::)/.test(location.slice(ancestor.length))
}

/**
 * Where the cursor goes when a panel arrives somewhere (Total Commander):
 * on the place you came from — the folder itself, or, after jumping several
 * levels up (breadcrumb, archive exit, home page), on the child of this
 * listing that leads back to it. Failing that, on `rememberedName`: the row
 * the cursor was on when this location was last left (history Alt+Left/Right).
 * Returns -1 when neither applies (the cursor then starts at the top).
 */
export function findReturnCursor(
  entries: Entry[],
  fromLocationId: string | null,
  rememberedName?: string | null
): number {
  if (fromLocationId) {
    const exact = findEntryIndexById(entries, fromLocationId)
    if (exact >= 0) return exact
    let best = -1
    entries.forEach((e, i) => {
      if (isSelfOrAncestorLocation(e.id, fromLocationId) && (best < 0 || e.id.length > entries[best].id.length)) {
        best = i
      }
    })
    if (best >= 0) return best
  }
  if (rememberedName) return findEntryIndexByName(entries, rememberedName)
  return -1
}

interface BuildDirViewOpts {
  showHidden: boolean
  sortConfig: SortConfig
  /** Whether a ".." row will be rendered above the entry list. */
  hasParentRow: boolean
  /**
   * Given the sorted+filtered entries, return the index of the entry that
   * should receive the cursor, or -1 to fall through to the default (0).
   */
  findCursor?: (entries: Entry[]) => number
  /** Optional clamp target — useful for refresh() when nothing matches. */
  fallbackCursor?: number
}

export function buildDirView(result: ReadDirectoryResult, opts: BuildDirViewOpts): BuiltDirView {
  let entries = result.entries
  if (!opts.showHidden) entries = entries.filter((e) => !e.attributes.hidden)
  entries = sortEntries(entries, opts.sortConfig)

  const offset = opts.hasParentRow ? 1 : 0
  const maxIdx = entries.length - 1 + offset

  let cursorIndex = 0
  if (opts.findCursor) {
    const found = opts.findCursor(entries)
    if (found >= 0) cursorIndex = found + offset
    else if (opts.fallbackCursor !== undefined) cursorIndex = opts.fallbackCursor
  } else if (opts.fallbackCursor !== undefined) {
    cursorIndex = opts.fallbackCursor
  }

  // Clamp so a refresh that deleted entries doesn't leave cursor past the end.
  cursorIndex = Math.max(0, Math.min(cursorIndex, Math.max(0, maxIdx)))

  return {
    entries,
    cursorIndex,
    parentId: result.parentId,
    extraColumns: result.extraColumns || []
  }
}
