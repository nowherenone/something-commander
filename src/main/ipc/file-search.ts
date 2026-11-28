import * as fs from 'fs/promises'
import * as path from 'path'
import { contentPatternToRegExp, globToRegExp } from '@shared/glob'

export interface SearchResult {
  path: string
  name: string
  isDirectory: boolean
  size: number
}

export interface SearchToken {
  cancelled: boolean
}

/** Files larger than this are not read for a content search (they would stall it). */
const MAX_CONTENT_BYTES = 32 * 1024 * 1024

/**
 * Walk `rootPath` and collect entries whose name matches `pattern` (and, when
 * given, whose text matches `contentPattern`). Stops at `maxResults` or as
 * soon as `token.cancelled` is set, returning what was found so far.
 */
export async function searchFiles(
  rootPath: string,
  pattern: string,
  contentPattern: string,
  maxResults: number,
  token: SearchToken = { cancelled: false }
): Promise<SearchResult[]> {
  const results: SearchResult[] = []
  const regex = globToRegExp(pattern)
  const contentRegex = contentPattern ? contentPatternToRegExp(contentPattern) : null
  const done = (): boolean => token.cancelled || results.length >= maxResults

  async function walk(dir: string): Promise<void> {
    if (done()) return
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (done()) return
        const fullPath = path.join(dir, entry.name)
        const matches = regex.test(entry.name)

        if (entry.isDirectory()) {
          if (matches && !contentPattern) {
            results.push({ path: fullPath, name: entry.name, isDirectory: true, size: 0 })
          }
          await walk(fullPath)
        } else if (matches) {
          try {
            const stat = await fs.stat(fullPath)
            if (contentRegex) {
              if (!stat.isFile() || stat.size > MAX_CONTENT_BYTES) continue
              const content = await fs.readFile(fullPath, 'utf-8')
              if (token.cancelled) return
              if (!contentRegex.test(content)) continue
            }
            results.push({ path: fullPath, name: entry.name, isDirectory: false, size: stat.size })
          } catch { /* skip unreadable */ }
        }
      }
    } catch { /* skip dirs we can't read */ }
  }

  await walk(rootPath)
  return results
}

const active = new Map<string, SearchToken>()

/** Run a search that `cancelSearch(searchId)` can stop. */
export async function runSearch(
  searchId: string | undefined,
  rootPath: string,
  pattern: string,
  contentPattern: string,
  maxResults: number
): Promise<SearchResult[]> {
  const token: SearchToken = { cancelled: false }
  if (searchId) active.set(searchId, token)
  try {
    return await searchFiles(rootPath, pattern, contentPattern, maxResults, token)
  } finally {
    if (searchId && active.get(searchId) === token) active.delete(searchId)
  }
}

export function cancelSearch(searchId: string): boolean {
  const token = active.get(searchId)
  if (!token) return false
  token.cancelled = true
  return true
}
