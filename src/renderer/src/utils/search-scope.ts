/** Where the search dialog searches, and how results map back to panel locations. */
import { globToRegExp } from '@shared/glob'

export interface SearchResult {
  path: string
  name: string
  isDirectory: boolean
  size: number
}

export type SearchScope =
  | { kind: 'local'; root: string; label: string }
  | { kind: 'archive'; root: string; label: string }
  | { kind: 'none'; label: string; reason: string }

interface TabLike {
  pluginId: string
  locationId: string | null
  locationDisplay?: string
}

/**
 * What can be searched from this panel. A local folder is walked on disk, an
 * archive through its listing; the Filesystems page and network panels cannot
 * be searched — and say so instead of answering "No files found".
 */
export function searchScopeFor(tab: TabLike): SearchScope {
  const label = tab.locationDisplay || tab.locationId || ''
  if (tab.pluginId === 'local-filesystem') {
    if (!tab.locationId) {
      return {
        kind: 'none',
        label: label || 'Filesystems',
        reason: 'Open a folder first — this page lists drives and bookmarks, there is nothing to search.'
      }
    }
    return { kind: 'local', root: tab.locationId, label: tab.locationId }
  }
  if (tab.pluginId === 'archive' && tab.locationId) {
    return { kind: 'archive', root: tab.locationId, label }
  }
  return {
    kind: 'none',
    label,
    reason: 'Search works in local folders and archives. Copy the files to a local folder to search them.'
  }
}

export interface EnumeratedItem {
  sourcePath: string
  relativePath: string
  size: number
  isDirectory: boolean
}

/** Name search over an archive listing (as returned by `enumerateFiles`). */
export function searchArchiveListing(
  items: readonly EnumeratedItem[],
  rootId: string,
  pattern: string,
  maxResults: number
): SearchResult[] {
  const regex = globToRegExp(pattern)
  const out: SearchResult[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (out.length >= maxResults) break
    if (item.sourcePath === rootId || seen.has(item.sourcePath)) continue
    const name = item.relativePath.replace(/\/+$/, '').split('/').pop() || ''
    if (!name || !regex.test(name)) continue
    seen.add(item.sourcePath)
    out.push({ path: item.sourcePath, name, isDirectory: item.isDirectory, size: item.isDirectory ? 0 : item.size })
  }
  return out
}

/**
 * The location that lists `resultPath`: its folder on disk, or its folder
 * inside the archive (`x.zip::dir/a.txt` → `x.zip::dir/`, `x.zip::a.txt` → `x.zip::`).
 */
export function parentOfResult(resultPath: string, scope: SearchScope['kind']): string {
  if (scope === 'archive') {
    const trimmed = resultPath.replace(/\/+$/, '')
    const sep = trimmed.lastIndexOf('::')
    const slash = trimmed.lastIndexOf('/')
    if (sep >= 0 && slash > sep) return trimmed.slice(0, slash + 1)
    return sep >= 0 ? trimmed.slice(0, sep + 2) : trimmed
  }
  const parent = resultPath.replace(/[\\/][^\\/]+[\\/]?$/, '')
  if (parent === '') return resultPath.startsWith('/') ? '/' : resultPath
  return /^[a-zA-Z]:$/.test(parent) ? parent + '\\' : parent
}

/** Results shown at most; one more is requested to learn whether there are more. */
export const SEARCH_LIMIT = 500
