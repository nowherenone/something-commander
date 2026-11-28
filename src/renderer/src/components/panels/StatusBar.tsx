import React, { useEffect, useState } from 'react'
import type { Entry } from '@shared/types'
import { formatCompactSize } from '../../utils/format'
import styles from '../../styles/panels.module.css'

interface StatusBarProps {
  entries: Entry[]
  selectedIds: Set<string>
  locationId: string | null
  pluginId?: string
}

export function StatusBar({ entries, selectedIds, locationId, pluginId }: StatusBarProps): React.JSX.Element {
  const [diskSpace, setDiskSpace] = useState<{ free: number; total: number } | null>(null)

  useEffect(() => {
    if (!locationId) {
      setDiskSpace(null)
      return
    }
    const pid = pluginId || 'local-filesystem'
    window.api.util.getDiskSpace(pid, locationId).then(setDiskSpace)
  }, [pluginId, locationId])

  const fileCount = entries.filter((e) => !e.isContainer).length
  const dirCount = entries.filter((e) => e.isContainer).length
  const selectedCount = selectedIds.size

  let selectedSize = 0
  if (selectedCount > 0) {
    for (const entry of entries) {
      if (selectedIds.has(entry.id) && entry.size > 0) {
        selectedSize += entry.size
      }
    }
  }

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
            <span className={styles.statusSelectedSize}>{formatCompactSize(selectedSize)}</span>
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
