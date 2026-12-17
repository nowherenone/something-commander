import React, { useCallback, useEffect, useState, useRef } from 'react'
import type { Entry } from '@shared/types'
import type { PanelId } from '../../stores/app-store'
import { formatCompactSize, formatDate } from '../../utils/format'
import { splitNameForList } from '../../utils/list-window'
import { EntryIcon } from '../icons'
import { useSettingsStore } from '../../stores/settings-store'
import { useDragStore } from '../../stores/drag-store'
import { usePanelStore } from '../../stores/panel-store'
import styles from '../../styles/file-list.module.css'

function DriveSizeBar({ driveId, pluginId }: { driveId: string; pluginId?: string }): React.JSX.Element | null {
  const [space, setSpace] = useState<{ free: number; total: number } | null>(null)

  useEffect(() => {
    const pid = pluginId || 'local-filesystem'
    window.api.util.getDiskSpace(pid, driveId).then(setSpace)
  }, [driveId, pluginId])

  if (!space || space.total <= 0) return null

  const usedPct = Math.round(((space.total - space.free) / space.total) * 100)

  return (
    <span className={styles.driveBar}>
      <span className={styles.driveBarFill} style={{ width: `${usedPct}%` }} />
    </span>
  )
}

interface EntryRowProps {
  entry: Entry
  panelId: PanelId
  pluginId?: string
  isCursor: boolean
  isPanelActive?: boolean
  isSelected: boolean
  /** Zebra stripe — by listing index, since only a window of rows is mounted. */
  isStriped?: boolean
  isCalculating?: boolean
  isError?: boolean
  isRenaming?: boolean
  /** Folder-row drop highlighting (F-16). */
  isRowDropTarget?: boolean
  onRowDragOver?: (entry: Entry, e: React.DragEvent) => void
  onRowDrop?: (entry: Entry, e: React.DragEvent) => void
  onRowDragLeave?: (entry: Entry, e: React.DragEvent) => void
  onClick: (e: React.MouseEvent) => void
  onDoubleClick: () => void
  onContextMenu?: (e: React.MouseEvent) => void
  onRenameCommit?: (newName: string) => void | Promise<void>
  onRenameCancel?: () => void
}

export const EntryRow = React.memo(function EntryRow({
  entry,
  panelId,
  pluginId,
  isCursor,
  isPanelActive = true,
  isSelected,
  isStriped = false,
  isCalculating,
  isError,
  isRenaming = false,
  isRowDropTarget = false,
  onRowDragOver,
  onRowDrop,
  onRowDragLeave,
  onClick,
  onDoubleClick,
  onContextMenu,
  onRenameCommit,
  onRenameCancel
}: EntryRowProps): React.JSX.Element {
  const dateFormat = useSettingsStore((s) => s.dateFormat)
  const isDragging = useDragStore((s) => s.isDragging && s.draggedEntries.some((e) => e.id === entry.id))

  const isDrive = entry.iconHint === 'drive' || entry.iconHint === 'network'
  const canDrag = entry.id !== '__parent__' && !isDrive

  const classNames = [
    styles.entryRow,
    isCursor ? (isPanelActive ? styles.cursor : styles.cursorInactive) : '',
    isSelected ? styles.selected : '',
    isStriped ? styles.striped : '',
    entry.isContainer ? styles.container : '',
    isError ? styles.errorEntry : '',
    isDragging ? styles.dragging : '',
    isRowDropTarget ? styles.rowDropTarget : '',
    isRenaming ? styles.renaming : ''
  ]
    .filter(Boolean)
    .join(' ')

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      if (!canDrag) {
        e.preventDefault()
        return
      }

      const panelStore = usePanelStore.getState()
      const tab = panelStore.getActiveTab(panelId)

      // If dragged entry is selected, drag all selected entries; otherwise just this one
      let dragEntries: Entry[]
      if (tab.selectedEntryIds.has(entry.id)) {
        dragEntries = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
      } else {
        dragEntries = [entry]
      }

      // Filter out non-draggable entries
      dragEntries = dragEntries.filter(
        (e) => e.id !== '__parent__' && e.iconHint !== 'drive' && e.iconHint !== 'network'
      )
      if (dragEntries.length === 0) {
        e.preventDefault()
        return
      }

      // Store drag state (must happen before preventDefault for native drag)
      useDragStore.getState().startDrag(panelId, dragEntries, tab.pluginId, tab.locationId)

      // For local filesystem entries, use native OS drag so files can be
      // dropped onto external apps (VSCode, desktop, file managers).
      // preventDefault() is required — it tells the browser to yield the
      // drag session so Electron's startDrag() can initiate an OS-level one.
      if (tab.pluginId === 'local-filesystem') {
        e.preventDefault()
        const filePaths = dragEntries.map((e) => e.id)
        window.api.util.startNativeDrag(filePaths)
      } else {
        // Non-local entries (SFTP, S3, archive): use HTML5 drag for internal
        // panel-to-panel DnD only — no OS-level drag since there are no local paths.
        e.dataTransfer.effectAllowed = 'copyMove'

        const ghost = document.createElement('div')
        ghost.textContent =
          dragEntries.length === 1 ? dragEntries[0].name : `${dragEntries.length} items`
        ghost.style.cssText =
          'position:absolute;top:-1000px;padding:4px 12px;background:#333;color:#fff;border-radius:4px;font-size:13px;white-space:nowrap;'
        document.body.appendChild(ghost)
        e.dataTransfer.setDragImage(ghost, 0, 0)
        setTimeout(() => document.body.removeChild(ghost), 0)
      }
    },
    [entry, panelId, canDrag]
  )

  const handleDragEnd = useCallback(() => {
    useDragStore.getState().endDrag()
  }, [])

  const renderSize = (): React.ReactNode => {
    if (isDrive) {
      return <DriveSizeBar driveId={entry.id} pluginId={pluginId} />
    }
    if (entry.isContainer) {
      if (isCalculating) {
        return <span className={styles.sizeLoading}>...</span>
      }
      return entry.size > 0 ? formatCompactSize(entry.size) : '<DIR>'
    }
    return formatCompactSize(entry.size)
  }

  const columns = splitNameForList(entry)

  return (
    <div
      className={classNames}
      role="row"
      data-entry-name={entry.id === '__parent__' ? '..' : entry.name}
      data-cursor={isCursor}
      data-selected={isSelected}
      data-kind={entry.iconHint}
      data-executable={entry.attributes.executable ? 'true' : undefined}
      aria-selected={isSelected}
      draggable={canDrag}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragEnter={onRowDragOver ? (e) => onRowDragOver(entry, e) : undefined}
      onDragOver={onRowDragOver ? (e) => onRowDragOver(entry, e) : undefined}
      onDrop={onRowDrop ? (e) => onRowDrop(entry, e) : undefined}
      onDragLeave={onRowDragLeave ? (e) => onRowDragLeave(entry, e) : undefined}
      onClick={isRenaming ? undefined : onClick}
      onDoubleClick={isRenaming ? undefined : onDoubleClick}
      onContextMenu={onContextMenu}
    >
      <div className={styles.colName}>
        <span className={styles.icon} aria-hidden="true"><EntryIcon hint={entry.iconHint} /></span>
        {isRenaming ? (
          <RenameInput
            initialName={entry.name}
            isContainer={!!entry.isContainer}
            onCommit={onRenameCommit}
            onCancel={onRenameCancel}
          />
        ) : (
          // white-space: pre — a leading / trailing space is part of the name
          // and must be visible (" lead" is not "lead").
          <span className={styles.fileName} style={PRESERVE_SPACES}>{columns.name}</span>
        )}
      </div>
      <div className={styles.colExt}>{columns.ext}</div>
      <div className={styles.colSize}>{renderSize()}</div>
      <div className={styles.colDate}>{formatDate(entry.modifiedAt, dateFormat)}</div>
    </div>
  )
})

/** Names keep their leading / trailing spaces on screen. */
const PRESERVE_SPACES: React.CSSProperties = { whiteSpace: 'pre' }

interface RenameInputProps {
  initialName: string
  isContainer: boolean
  onCommit?: (newName: string) => void | Promise<void>
  onCancel?: () => void
}

export function RenameInput({ initialName, isContainer, onCommit, onCancel }: RenameInputProps): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelledRef = useRef(false)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    // Select basename (everything before last dot for files)
    let end = initialName.length
    if (!isContainer) {
      const dot = initialName.lastIndexOf('.')
      if (dot > 0) end = dot
    }
    input.setSelectionRange(0, end)
  }, [initialName, isContainer])

  /**
   * The typed name, verbatim: leading / trailing spaces are part of a name
   * (a file called "trail " must not become "trail" because Enter was
   * pressed). Nothing changed, or only blanks → no rename at all.
   */
  const finish = (): void => {
    const val = inputRef.current?.value ?? ''
    if (val.trim() && val !== initialName) onCommit?.(val)
    else onCancel?.()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter' || e.key === 'Tab') {
      // Tab commits like Enter and the keyboard returns to the list — it
      // used to walk on into the toolbar buttons behind the panel.
      e.preventDefault()
      cancelledRef.current = true
      finish()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelledRef.current = true
      onCancel?.()
    }
  }

  const handleBlur = () => {
    if (cancelledRef.current) return
    finish()
  }

  return (
    <input
      ref={inputRef}
      className={`inline-rename-input ${styles.renameInput}`}
      defaultValue={initialName}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      spellCheck={false}
    />
  )
}
