import React, { useEffect, useState } from 'react'
import type { Entry } from '@shared/types'
import { formatCompactSize, formatSize } from '../../utils/format'
import styles from '../../styles/panels.module.css'

interface StatusBarProps {
  entries: Entry[]
  selectedIds: Set<string>
  locationId: string | null
  pluginId?: string
  /** Folder rows drawn besides `entries` (the home page's bookmarks). */
  extraDirCount?: number
}

/**
 * What the status bar says about a listing. `entries` are the rows on screen
 * (after the hidden-files setting and the quick filter), and only those can
 * count as selected: "3 selected" must match three highlighted rows.
 */
export function statusCounts(
  entries: Entry[],
  selectedIds: ReadonlySet<string>,
  extraDirCount = 0
): { fileCount: number; dirCount: number; selectedCount: number; selectedSize: number } {
  let fileCount = 0
  let dirCount = extraDirCount
  let selectedCount = 0
  let selectedSize = 0
  for (const entry of entries) {
    if (entry.isContainer) dirCount++
    else fileCount++
    if (selectedIds.has(entry.id)) {
      selectedCount++
      if (entry.size > 0) selectedSize += entry.size
    }
  }
  return { fileCount, dirCount, selectedCount, selectedSize }
}

export function StatusBar({ entries, selectedIds, locationId, pluginId, extraDirCount = 0 }: StatusBarProps): React.JSX.Element {
  const [diskSpace, setDiskSpace] = useState<{ free: number; total: number } | null>(null)

  useEffect(() => {
    if (!locationId) {
      setDiskSpace(null)
      return
    }
    const pid = pluginId || 'local-filesystem'
    window.api.util.getDiskSpace(pid, locationId).then(setDiskSpace)
  }, [pluginId, locationId])

  const { fileCount, dirCount, selectedCount, selectedSize } = statusCounts(
    entries,
    selectedIds,
    extraDirCount
  )

  const usedPct = diskSpace && diskSpace.total > 0
    ? Math.round(((diskSpace.total - diskSpace.free) / diskSpace.total) * 100)
    : 0

  return (
    <div className={styles.statusBar}>
      <span>
        {fileCount} file{fileCount !== 1 ? 's' : ''}, {dirCount} dir{dirCount !== 1 ? 's' : ''}
      </span>
      {selectedCount > 0 && (
        <span className={styles.statusSelected}>
          {selectedCount} selected
          {selectedSize > 0 && (
            <span className={styles.statusSelectedSize}>{formatSize(selectedSize)}</span>
          )}
        </span>
      )}
      {diskSpace && diskSpace.total > 0 && (
        <span className={styles.diskSpace}>
          <span className={styles.diskBar}>
            <span className={styles.diskBarFill} style={{ width: `${usedPct}%`, display: 'block', height: '100%' }} />
          </span>
          <span>{formatCompactSize(diskSpace.free)} / {formatCompactSize(diskSpace.total)}</span>
        </span>
      )}
    </div>
  )
}
