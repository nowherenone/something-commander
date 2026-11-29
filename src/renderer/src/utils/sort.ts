import type { Entry } from '@shared/types'

export type SortField = 'name' | 'extension' | 'size' | 'modifiedAt'
export type SortDirection = 'asc' | 'desc'

export interface SortConfig {
  field: SortField
  direction: SortDirection
}

/**
 * The direction a column sorts in when it is first chosen (Total Commander):
 * size and date put the largest / newest first; name and extension go A→Z.
 */
export function defaultSortDirection(field: SortField): SortDirection {
  return field === 'size' || field === 'modifiedAt' ? 'desc' : 'asc'
}

/**
 * The sort after the user picks `field` (header click, Ctrl+F3…F6): a new
 * column starts in its default direction; the current column flips.
 */
export function nextSortConfig(current: SortConfig, field: SortField): SortConfig {
  if (current.field !== field) return { field, direction: defaultSortDirection(field) }
  return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export function sortEntries(entries: Entry[], config: SortConfig): Entry[] {
  const sorted = [...entries]
  const dir = config.direction === 'asc' ? 1 : -1

  sorted.sort((a, b) => {
    // Containers always come first
    if (a.isContainer && !b.isContainer) return -1
    if (!a.isContainer && b.isContainer) return 1

    switch (config.field) {
      case 'name':
        return dir * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      case 'extension': {
        const extA = (a.meta.extension as string) || ''
        const extB = (b.meta.extension as string) || ''
        const cmp = extA.localeCompare(extB, undefined, { sensitivity: 'base' })
        return cmp !== 0 ? dir * cmp : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      }
      case 'size':
        return dir * (a.size - b.size)
      case 'modifiedAt':
        return dir * (a.modifiedAt - b.modifiedAt)
      default:
        return 0
    }
  })

  return sorted
}
