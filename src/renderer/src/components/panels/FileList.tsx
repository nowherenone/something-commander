import React, { useCallback, useRef, useLayoutEffect, useState } from 'react'
import { canShowNativeProperties, showNativeProperties } from '../../utils/native-properties'
import type { Entry } from '@shared/types'
import type { PanelId } from '../../stores/app-store'
import { EntryRow } from './EntryRow'
import { useDragStore, type DropRequest } from '../../stores/drag-store'
import { useAppStore } from '../../stores/app-store'
import { useSettingsStore } from '../../stores/settings-store'
import { usePanelStore } from '../../stores/panel-store'
import { useOperationsStore } from '../../stores/operations-store'
import { dispatchCommand } from '../../commands/registry'
import { showToast } from '../../components/layout/Toast'
import { wouldCopyIntoSelf } from '../../utils/entry-helpers'
import { allowedDropEffect, classifyDrop, resolveRowDropTarget } from '../../utils/drop-classify'
import { computeWindow, scrollTopForIndex } from '../../utils/list-window'
import styles from '../../styles/file-list.module.css'

interface FileListProps {
  panelId: PanelId
  pluginId: string
  entries: Entry[]
  cursorIndex: number
  selectedIds: Set<string>
  calculatingIds: Set<string>
  errorFolderIds: Set<string>
  isActive: boolean
  renamingId?: string | null
  onCursorChange: (index: number) => void
  onSelect: (entryId: string) => void
  onActivate: (entry: Entry) => void
  onStartRename?: (entry: Entry) => void
  onRenameCommit?: (entry: Entry, newName: string) => void | Promise<void>
  onRenameCancel?: () => void
}

/** Display rows that are not real files: never selectable, never an action target. */
function isVirtualRow(entry: Entry): boolean {
  return (
    entry.id === '__parent__' ||
    entry.iconHint === 'drive' ||
    entry.iconHint === 'network' ||
    entry.meta?.bookmark === true
  )
}

/**
 * Start a dropped transfer. The owner of the copy/move confirmation dialog
 * can register `dropHandler` on the drag store to confirm it first; without
 * one the operation is queued directly.
 */
function startDrop(request: DropRequest): void {
  const handler = useDragStore.getState().dropHandler
  if (handler && handler(request)) return
  useOperationsStore.getState().enqueue(request)
}

export function FileList({
  panelId,
  pluginId,
  entries,
  cursorIndex,
  selectedIds,
  calculatingIds,
  errorFolderIds,
  isActive,
  renamingId,
  onCursorChange,
  onSelect: _onSelect,
  onActivate,
  onStartRename,
  onRenameCommit,
  onRenameCancel
}: FileListProps): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  // Display index where the last plain/ctrl click landed — the anchor for
  // shift-click range selection.
  const shiftAnchorRef = useRef<number | null>(null)
  const isDropTarget = useDragStore(
    (s) => (s.isDragging || s.externalDrag) && s.dropTargetPanelId === panelId
  )
  const rowDropTargetId = useDragStore((s) => s.rowDropTargetId)
  const externalDrag = useDragStore((s) => s.externalDrag)
  const dragSourcePluginId = useDragStore((s) => s.dragSourcePluginId)

  // ── Virtualization ──
  // Only the rows in (and just around) the viewport are mounted; a spacer
  // keeps the scroll height of the full listing. Row height is the user's
  // setting, the same number useKeyboard's pageStep() divides clientHeight by.
  const rowHeight = useSettingsStore((s) => s.rowHeight) || 24
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  // The empty state renders a different element, so re-measure when rows appear.
  const hasRows = entries.length > 0

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const measure = (): void => setViewportHeight(el.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasRows])

  // Keep the cursor row in view: on every cursor move (arrows, Home/End,
  // paging, clicks), when a listing arrives with the cursor mid-list, after a
  // refresh, and when the viewport or row height changes.
  const cursorEntryId = entries[cursorIndex]?.id
  const firstEntryId = entries[0]?.id
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || cursorIndex < 0 || cursorIndex >= entries.length) return
    const current = el.scrollTop
    const next = scrollTopForIndex(cursorIndex, rowHeight, current, el.clientHeight)
    if (next !== current) el.scrollTop = next
    setScrollTop(next)
  }, [cursorIndex, cursorEntryId, firstEntryId, entries.length, rowHeight, viewportHeight])

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop)
  }, [])

  /**
   * Mouse selection model: plain click moves the cursor only (orthodox —
   * Insert/Space keep owning selection), ctrl-click toggles a row, shift-click
   * selects the range from the last clicked row. Selection state lives in the
   * panel store; selectRange indexes raw entries, so display rows that aren't
   * entries (parent '..', bookmarks, drives) are skipped.
   */
  const handleClick = useCallback(
    (index: number, e: React.MouseEvent) => {
      const store = usePanelStore.getState()
      const tab = store.getActiveTab(panelId)
      const entry = entries[index]
      const offset = entries[0]?.id === '__parent__' ? 1 : 0

      if (e.shiftKey && entry) {
        const anchor = shiftAnchorRef.current ?? tab.cursorIndex
        store.selectRange(panelId, anchor - offset, index - offset)
        onCursorChange(index)
        return
      }

      shiftAnchorRef.current = index

      if ((e.ctrlKey || e.metaKey) && entry) {
        if (!isVirtualRow(entry)) store.toggleSelect(panelId, entry.id)
      }
      onCursorChange(index)
    },
    [entries, onCursorChange, panelId]
  )

  const handleDoubleClick = useCallback(
    (entry: Entry) => {
      onActivate(entry)
    },
    [onActivate]
  )

  /** OS files dragged in from Finder/Explorer land as a copy op (F-16). */
  const enqueueExternalCopy = useCallback(
    (paths: string[], destDisplay: string, destLocationId: string, destPluginId: string) => {
      if (paths.length === 0) {
        showToast('Could not read the dropped files')
        return
      }
      const entries: Entry[] = paths.map((p) => ({
        id: p,
        name: p.split(/[\\/]/).pop() || p,
        isContainer: false,
        size: -1,
        modifiedAt: 0,
        mimeType: '',
        iconHint: 'file',
        meta: {},
        attributes: { readonly: false, hidden: false, symlink: false }
      }))
      startDrop({
        type: 'copy',
        sourceEntries: entries,
        sourcePluginId: 'local-filesystem',
        destinationDisplay: destDisplay,
        destinationLocationId: destLocationId,
        destinationPluginId: destPluginId
      })
    },
    []
  )

  /**
   * What this drop is, judged by its payload (see classifyDrop): our own rows
   * coming back from a native drag, or files from another application.
   */
  const readDrop = useCallback((e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer.files)
    const paths = files.map((f) => window.api.util.getPathForFile(f)).filter((p) => !!p)
    const kind = classifyDrop(useDragStore.getState(), files.length > 0 ? paths : null)
    return { kind, paths }
  }, [])

  // Also the dragenter handler: when the pointer crosses between two elements,
  // Chromium sends only dragenter, and letting go right then drops nothing
  // unless that event was accepted too.
  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      const dragState = useDragStore.getState()
      const hasFiles = Array.from(e.dataTransfer.types).includes('Files')
      if (!dragState.isDragging && !hasFiles) return

      if (hasFiles) {
        // A file payload is always droppable here: it is either an OS drop
        // (copy into this directory, F-16) or our own native drag. Which one
        // is only knowable at drop time, so never refuse it on hover — a
        // drag store left over from an earlier drag must not block the drop.
        e.preventDefault()
        const ownPanel = dragState.isDragging && dragState.dragSourcePanelId === panelId
        e.dataTransfer.dropEffect = allowedDropEffect(
          !dragState.isDragging || ownPanel || e.ctrlKey ? 'copy' : 'move',
          e.dataTransfer.effectAllowed
        )
        if (!dragState.isDragging) useDragStore.getState().setExternalDrag(true)
        // Over its own folder's background a drop does nothing: promise nothing.
        useDragStore.getState().setDropTarget(ownPanel ? null : panelId)
        return
      }
      if (dragState.dragSourcePanelId === panelId) {
        // Same panel: only folder-row drops are meaningful (handled per row);
        // dropping on the listing background would be a no-op move.
        e.dataTransfer.dropEffect = 'none'
        useDragStore.getState().setDropTarget(null)
        return
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'
      useDragStore.getState().setDropTarget(panelId)
    },
    [panelId]
  )

  const handleDrop = useCallback(
    (e: React.DragEvent, destOverride?: { display: string; locationId: string }) => {
      e.preventDefault()
      const dragState = useDragStore.getState()
      const { kind, paths } = readDrop(e)
      if (kind === 'none') {
        useDragStore.getState().endDrag()
        return
      }

      const destTab = usePanelStore.getState().getActiveTab(panelId)
      const destDisplay = destOverride?.display ?? destTab.locationDisplay
      const destLocationId = destOverride?.locationId ?? destTab.locationId
      if (!destLocationId) {
        showToast('Select a destination folder')
        useDragStore.getState().endDrag()
        return
      }

      if (kind === 'external') {
        enqueueExternalCopy(paths, destDisplay, destLocationId, destTab.pluginId)
      } else if (
        dragState.dragSourcePluginId === destTab.pluginId &&
        dragState.dragSourceLocationId === destLocationId
      ) {
        // Dropped back into the directory it came from — nothing to do.
      } else if (wouldCopyIntoSelf(dragState.draggedEntries, destLocationId)) {
        // A folder dropped into its own subtree (other panel showing a subfolder).
        showToast('Cannot move into self or subfolder')
      } else {
        const isCrossPlugin = dragState.dragSourcePluginId !== destTab.pluginId
        const opType = e.ctrlKey || isCrossPlugin ? 'copy' : 'move'
        startDrop({
          type: opType,
          sourceEntries: dragState.draggedEntries,
          sourcePluginId: dragState.dragSourcePluginId!,
          destinationDisplay: destDisplay,
          destinationLocationId: destLocationId,
          destinationPluginId: destTab.pluginId
        })
      }

      useDragStore.getState().endDrag()
    },
    [panelId, enqueueExternalCopy, readDrop]
  )

  // Folder-row drops (F-16): internal same-panel moves into a subfolder,
  // cross-panel drops onto a folder, and OS files dropped on a folder.
  const handleRowDragOver = useCallback(
    (entry: Entry, e: React.DragEvent) => {
      const dragState = useDragStore.getState()
      const external =
        !dragState.isDragging && Array.from(e.dataTransfer.types).includes('Files')
      if (!dragState.isDragging && !external) return
      // ".." stands for the real parent folder; where there is none (drives
      // page, archive root) the row is not a destination.
      const target = resolveRowDropTarget(entry, usePanelStore.getState().getActiveTab(panelId))
      if (!target.ok) {
        if (entry.id === '__parent__') {
          // Refuse here rather than letting the list background claim it.
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'none'
          useDragStore.getState().setRowDropTarget(null)
        }
        return
      }
      e.preventDefault()
      e.stopPropagation() // the row owns this drop — not the list background
      const crossDevice =
        !external &&
        usePanelStore.getState().getActiveTab(panelId).pluginId !== dragState.dragSourcePluginId
      e.dataTransfer.dropEffect = allowedDropEffect(
        external || crossDevice || e.ctrlKey ? 'copy' : 'move',
        e.dataTransfer.effectAllowed
      )
      if (external) useDragStore.getState().setExternalDrag(true)
      useDragStore.getState().setDropTarget(panelId)
      useDragStore.getState().setRowDropTarget(entry.id)
    },
    [panelId]
  )

  const handleRowDrop = useCallback(
    (entry: Entry, e: React.DragEvent) => {
      const destTab = usePanelStore.getState().getActiveTab(panelId)
      const target = resolveRowDropTarget(entry, destTab)
      if (!target.ok) {
        // A file row: not a destination of its own, the drop belongs to the
        // list (this folder). The ".." row with no parent is refused outright.
        if (entry.id !== '__parent__') return
        e.preventDefault()
        e.stopPropagation()
        showToast(target.reason)
        useDragStore.getState().endDrag()
        return
      }

      e.stopPropagation()
      const dragState = useDragStore.getState()
      const { kind } = readDrop(e)

      if (
        kind === 'internal' &&
        (dragState.draggedEntries.some((d) => d.id === target.locationId) ||
          wouldCopyIntoSelf(dragState.draggedEntries, target.locationId))
      ) {
        e.preventDefault()
        showToast('Cannot move into self or subfolder')
        useDragStore.getState().endDrag()
        return
      }

      // The destination is the folder the row stands for — for ".." that is
      // the resolved parent folder, never a literal "…/.." path.
      void handleDrop(e, { display: target.display, locationId: target.locationId })
    },
    [panelId, handleDrop, readDrop]
  )

  const handleRowDragLeave = useCallback((entry: Entry, e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    const s = useDragStore.getState()
    if (s.rowDropTargetId === entry.id) s.setRowDropTarget(null)
  }, [])

  const handleDragLeave = useCallback(
    (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        // The panel being entered hears first and may already have claimed the drop.
        const other = useDragStore.getState().dropTargetPanelId
        if (other && other !== panelId) return
        useDragStore.getState().setDropTarget(null)
        useDragStore.getState().setRowDropTarget(null)
        useDragStore.getState().setExternalDrag(false)
      }
    },
    [panelId]
  )

  /**
   * Right-click (Total Commander / Explorer rule): the click activates this
   * panel and moves the cursor to the row. A row outside the selection makes
   * the menu act on that row alone (the selection is cleared first); a row
   * inside it makes the menu act on the whole selection.
   */
  const handleContextMenu = useCallback(
    async (entry: Entry, index: number) => {
      useAppStore.getState().setActivePanel(panelId)
      const store = usePanelStore.getState()
      if (!store.getActiveTab(panelId).selectedEntryIds.has(entry.id)) {
        store.deselectAll(panelId)
      }
      shiftAnchorRef.current = index
      onCursorChange(index)
      if (isVirtualRow(entry)) {
        // "..", drives, bookmarks: nothing here can be renamed or deleted.
        if (entry.id === '__parent__') return
        const action = await window.api.util.showContextMenu([{ label: 'Open', id: 'open' }])
        if (action === 'open') onActivate(entry)
        return
      }
      const items = [
        { label: 'Open', id: 'open' },
        { label: 'Copy path', id: 'copyPath' },
        ...(canShowNativeProperties(pluginId, entry.id)
          ? [{ label: 'Properties (Alt+Enter)', id: 'properties' }]
          : []),
        { label: '', id: '', separator: true },
        { label: 'Rename (F2)', id: 'rename' },
        { label: '', id: '', separator: true },
        { label: 'Delete (F8)', id: 'delete' }
      ]
      const action = await window.api.util.showContextMenu(items)
      if (!action) return
      switch (action) {
        case 'open':
          onActivate(entry)
          break
        case 'copyPath':
          try {
            // Inside the selection the menu speaks for all of it.
            const tabNow = usePanelStore.getState().getActiveTab(panelId)
            const picked = tabNow.selectedEntryIds.has(entry.id)
              ? tabNow.entries.filter((x) => tabNow.selectedEntryIds.has(x.id))
              : [entry]
            await navigator.clipboard.writeText(picked.map((x) => x.id).join('\n'))
            showToast(picked.length > 1 ? `${picked.length} paths copied` : 'Path copied')
          } catch {
            showToast('Could not copy to clipboard')
          }
          break
        case 'properties':
          {
            const msg = await showNativeProperties(pluginId, entry.id)
            if (msg) showToast(msg)
          }
          break
        case 'delete':
          dispatchCommand('delete')
          break
        case 'rename':
          onStartRename?.(entry)
          break
      }
    },
    [onCursorChange, onActivate, onStartRename, pluginId]
  )

  const listClassName = `${styles.fileList}${isDropTarget ? ` ${styles.dropTarget}` : ''}`

  // What a drop here would do — surfaces the cross-device copy force (F-16).
  let dropHint = ''
  if (isDropTarget) {
    if (externalDrag) {
      dropHint = 'Drop to copy into this folder'
    } else if (dragSourcePluginId !== pluginId) {
      dropHint = 'Drop to copy — cross-device, copy forced'
    } else {
      dropHint = 'Drop to move here (Ctrl = copy)'
    }
  }

  if (entries.length === 0) {
    return (
      <div className={listClassName} onDragEnter={handleDragOver} onDragOver={handleDragOver} onDrop={(e) => handleDrop(e)} onDragLeave={handleDragLeave}>
        {dropHint && <div className={styles.dropHint}>{dropHint}</div>}
        <div className={styles.empty}>Empty</div>
      </div>
    )
  }

  const { start, end } = computeWindow(entries.length, rowHeight, scrollTop, viewportHeight)
  // The row being renamed stays mounted even when scrolled out of the window:
  // unmounting it would blur the input and commit a half-typed name.
  const renamingIndex = renamingId ? entries.findIndex((e) => e.id === renamingId) : -1
  const pinnedIndex = renamingIndex >= 0 && (renamingIndex < start || renamingIndex >= end) ? renamingIndex : -1

  const renderRow = (index: number): React.JSX.Element => {
    const entry = entries[index]
    return (
      <EntryRow
        key={entry.id}
        entry={entry}
        panelId={panelId}
        pluginId={pluginId}
        isCursor={index === cursorIndex}
        isPanelActive={isActive}
        isSelected={selectedIds.has(entry.id)}
        isStriped={index % 2 === 1}
        isCalculating={calculatingIds.has(entry.id)}
        isError={errorFolderIds.has(entry.id)}
        isRenaming={renamingId === entry.id}
        isRowDropTarget={rowDropTargetId === entry.id}
        onRowDragOver={handleRowDragOver}
        onRowDrop={handleRowDrop}
        onRowDragLeave={handleRowDragLeave}
        onClick={(e) => handleClick(index, e)}
        onDoubleClick={() => handleDoubleClick(entry)}
        onContextMenu={(e) => {
          e.preventDefault()
          // The panel's own handlers must not see this as a second event.
          e.stopPropagation()
          void handleContextMenu(entry, index)
        }}
        onRenameCommit={onRenameCommit ? (name) => onRenameCommit(entry, name) : undefined}
        onRenameCancel={onRenameCancel}
      />
    )
  }

  const rows: React.JSX.Element[] = []
  for (let i = start; i < end; i++) rows.push(renderRow(i))

  return (
    <div
      className={listClassName}
      ref={listRef}
      role="grid"
      aria-label="File list"
      aria-rowcount={entries.length}
      data-file-list={panelId}
      data-row-count={entries.length}
      onScroll={handleScroll}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDrop={(e) => handleDrop(e)}
      onDragLeave={handleDragLeave}
    >
      {dropHint && <div className={styles.dropHint} data-testid="drop-hint">{dropHint}</div>}
      <div
        className={styles.listSpacer}
        role="presentation"
        style={{ height: entries.length * rowHeight }}
      >
        <div
          className={styles.listWindow}
          role="presentation"
          style={{ transform: `translateY(${start * rowHeight}px)` }}
        >
          {rows}
        </div>
        {pinnedIndex >= 0 && (
          <div
            className={styles.listPinned}
            role="presentation"
            style={{ top: pinnedIndex * rowHeight }}
          >
            {renderRow(pinnedIndex)}
          </div>
        )}
      </div>
    </div>
  )
}
