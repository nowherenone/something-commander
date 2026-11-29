import React, { useCallback, useEffect } from 'react'
import type { PanelId } from '../../stores/app-store'
import { useAppStore } from '../../stores/app-store'
import { usePanelStore, parentOffset, homeBookmarks, maxCursorIndex } from '../../stores/panel-store'
import { resolveAddressInput, splitLocalPath } from '../../utils/address-input'
import { friendlyError } from '../../utils/friendly-error'
import { archiveExitTarget } from '../../utils/archive-path'
import { nextSortConfig, type SortField } from '../../utils/sort'
import { TabBar } from './TabBar'
import { DriveBookmarkMenu } from './DriveBookmarkMenu'
import { AddressBar } from './AddressBar'
import { ColumnHeaders } from './ColumnHeaders'
import { FileList } from './FileList'
import { QuickFilterBar } from './QuickFilterBar'
import { StatusBar } from './StatusBar'
import { showToast } from '../layout/Toast'
import { TreeView } from './TreeView'
import { InfoView } from './InfoView'
import { QuickView } from './QuickView'
import { useBookmarksStore } from '../../stores/bookmarks-store'
import { bookmarkDisplayEntries, buildDisplayEntries, isRenamableEntry } from '../../utils/display-entries'
import { breadcrumbSeparator, buildBreadcrumbSegments } from '../../utils/breadcrumb-segments'
import { restorePanelLocation } from '../../stores/layout-persistence'
import styles from '../../styles/panels.module.css'

/** Reactive bridge: subscribes to opposite panel's cursor for QuickView */
function QuickViewBridge({ panelId }: { panelId: PanelId }): React.JSX.Element {
  const otherPanelId = panelId === 'left' ? 'right' : 'left'
  const otherPanel = usePanelStore((s) => s[otherPanelId])
  const otherTab = otherPanel.tabs.find((t) => t.id === otherPanel.activeTabId) || otherPanel.tabs[0]

  // Same row arithmetic as the list itself: ".." takes row 0 inside a folder.
  const offset = otherTab ? parentOffset(otherTab) : 0
  const idx = (otherTab?.cursorIndex || 0) - offset
  const cursorEntry = otherTab && idx >= 0 && idx < otherTab.entries.length ? otherTab.entries[idx] : null

  return <QuickView entry={cursorEntry} pluginId={otherTab?.pluginId || 'local-filesystem'} />
}

interface FilePanelProps {
  panelId: PanelId
}

export function FilePanel({ panelId }: FilePanelProps): React.JSX.Element {
  const activePanel = useAppStore((s) => s.activePanel)
  const setActivePanel = useAppStore((s) => s.setActivePanel)
  const isActive = activePanel === panelId
  const viewMode = useAppStore((s) => panelId === 'left' ? s.leftViewMode : s.rightViewMode)

  const panel = usePanelStore((s) => s[panelId])
  const navigate = usePanelStore((s) => s.navigate)
  const setSort = usePanelStore((s) => s.setSort)
  const setCursor = usePanelStore((s) => s.setCursor)
  const toggleSelect = usePanelStore((s) => s.toggleSelect)
  const addTab = usePanelStore((s) => s.addTab)
  const closeTab = usePanelStore((s) => s.closeTab)
  const switchTab = usePanelStore((s) => s.switchTab)
  const getActiveTab = usePanelStore((s) => s.getActiveTab)

  const tab = getActiveTab(panelId)
  const renamingEntryId = usePanelStore((s) => {
    const p = s[panelId]
    const t = p.tabs.find((x) => x.id === p.activeTabId) || p.tabs[0]
    return t.renamingEntryId
  })
  const driveMenuOpenPanel = useAppStore((s) => s.driveMenuOpen)
  const openDriveMenu = useAppStore((s) => s.openDriveMenu)
  const closeDriveMenu = useAppStore((s) => s.closeDriveMenu)
  const driveMenuOpen = driveMenuOpenPanel === panelId

  // Restore this panel on mount only — saved layout tabs (F-11), falling back
  // to the legacy single-location blob, then to a $HOME landing page (F-12).
  useEffect(() => {
    void restorePanelLocation(panelId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelId])

  const handleActivate = useCallback(
    async (entry: { id: string; isContainer: boolean; name?: string }) => {
      if (entry.isContainer) {
        navigate(panelId, entry.id)
      } else {
        // Check if it's an archive — works for any plugin
        const isArchive = await window.api.util.isArchive(entry.id || entry.name || '')
        if (isArchive) {
          // Encode the source plugin in the archive path for non-local plugins
          const archiveRef = tab.pluginId === 'local-filesystem'
            ? entry.id
            : `${tab.pluginId}:${entry.id}`
          usePanelStore.getState().navigateWithPlugin(panelId, 'archive', `${archiveRef}::`)
          return
        }
        // Open with system default application (only for local files)
        if (tab.pluginId === 'local-filesystem') {
          // Non-empty result: something the user should know (e.g. an archive
          // format the app cannot browse, handed to the system app instead).
          void window.api.util.openFile(entry.id).then((note) => {
            if (note) showToast(note)
          })
        }
      }
    },
    [panelId, navigate, tab.pluginId]
  )

  const handleSort = useCallback(
    (field: SortField) => {
      setSort(panelId, nextSortConfig(tab.sortConfig, field))
    },
    [panelId, tab.sortConfig, setSort]
  )

  /**
   * Address bar Enter. Returns null when the panel went there, otherwise the
   * message the address bar shows while it keeps the edit open.
   */
  const handleNavigateAddress = useCallback(
    async (input: string): Promise<string | null> => {
      const store = usePanelStore.getState()
      const current = store.getActiveTab(panelId)
      const pluginId = current.pluginId
      const home = await window.api.util.getHomeDir().catch(() => '')
      const wanted = resolveAddressInput(input, { pluginId, locationId: current.locationId, home })
      if (wanted === null) return `Path not found: ${input.trim()}`

      const resolved = await window.api.plugins.resolveLocation(pluginId, wanted).catch(() => null)
      if (resolved === null) return `Path not found: ${wanted}`

      // A path to a FILE opens its folder with the cursor on the file.
      if (pluginId === 'local-filesystem') {
        const stat = await window.api.plugins.statEntry(pluginId, resolved).catch(() => null)
        const parts = stat && stat.isDirectory === false ? splitLocalPath(resolved) : null
        if (parts) {
          await store.navigateWithPlugin(panelId, pluginId, parts.dir, { silent: true })
          const there = usePanelStore.getState().getActiveTab(panelId)
          if (there.locationId !== parts.dir) return `Cannot open folder: ${parts.dir}`
          usePanelStore.getState().setCursorToName(panelId, parts.name)
          return null
        }
      }

      // Probe first so a folder we may not read reports here, in the edit,
      // instead of as a toast after the edit has closed. (An archive path
      // "x.zip::dir" is opened by navigate() itself, on the archive plugin.)
      if (!resolved.includes('::')) {
        try {
          await window.api.plugins.readDirectory(pluginId, resolved)
        } catch (err) {
          return friendlyError(err)
        }
      }
      await store.navigate(panelId, resolved)
      return null
    },
    [panelId]
  )

  // Inside an archive on the local disk the address bar shows where the
  // archive lives too ("/home/me/dl/[pack.zip]/sub"), not just "[pack.zip]".
  // Those leading segments are local folders, opened on the filesystem plugin.
  const archiveParent =
    tab.pluginId === 'archive' && tab.locationId ? archiveExitTarget(tab.locationId) : null
  const archiveParentSegments =
    archiveParent && archiveParent.pluginId === 'local-filesystem' && archiveParent.locationId
      ? buildBreadcrumbSegments('local-filesystem', archiveParent.locationId, archiveParent.locationId)
      : []
  const breadcrumbSegments = [
    ...archiveParentSegments,
    ...buildBreadcrumbSegments(tab.pluginId, tab.locationId, tab.locationDisplay)
  ]

  const handleSegmentClick = useCallback(
    (targetLocationId: string | null) => {
      const t = usePanelStore.getState().getActiveTab(panelId)
      // A folder segment in front of an archive: leave the archive for it.
      if (t.pluginId === 'archive' && targetLocationId && !targetLocationId.includes('::')) {
        void usePanelStore.getState().navigateWithPlugin(panelId, 'local-filesystem', targetLocationId)
        return
      }
      navigate(panelId, targetLocationId)
    },
    [panelId, navigate]
  )

  const handleGoUp = useCallback(() => {
    if (tab.parentId !== null) {
      navigate(panelId, tab.parentId)
    } else if (tab.pluginId === 'archive') {
      // Exiting an archive — back to the folder holding it, on the plugin
      // that owns it. The shared helper knows every plugin's id grammar
      // (`split('::')[0]` broke for archives on sftp / s3).
      const target = tab.locationId ? archiveExitTarget(tab.locationId) : null
      if (!target) return
      usePanelStore.getState().navigateWithPlugin(panelId, target.pluginId, target.locationId)
    } else if (tab.pluginId !== 'local-filesystem') {
      navigate(panelId, null)
    } else {
      navigate(panelId, null)
    }
  }, [panelId, tab.parentId, tab.pluginId, tab.locationId, navigate])

  const bookmarks = useBookmarksStore((s) => s.bookmarks)

  // Arriving on the home page the cursor goes where the store put it: on the
  // drive you came up from (Backspace from "/" lands on "/ (root)", like
  // Total Commander), else on the first row. (It used to jump to the first
  // bookmark, which buried the drive you had just left.)

  // Rows can vanish under the cursor without a navigation (a bookmark removed
  // from the drive menu while its row holds the cursor): pull the cursor back
  // onto the last row instead of leaving the list without one.
  const lastRow = maxCursorIndex(tab)
  useEffect(() => {
    if (tab.cursorIndex > lastRow) setCursor(panelId, lastRow)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRow, tab.cursorIndex, panelId, setCursor, bookmarks.length])

  // Home page rows after the drives: the bookmarks the quick filter left.
  const homeBookmarkEntries = bookmarkDisplayEntries(homeBookmarks(tab, bookmarks))
  const displayEntries = buildDisplayEntries(tab, homeBookmarkEntries)

  const handleEntryActivate = useCallback(
    (entry: { id: string; isContainer: boolean }) => {
      if (entry.id === '__parent__') {
        handleGoUp()
      } else {
        handleActivate(entry)
      }
    },
    [handleActivate, handleGoUp]
  )

  // Tab info for the TabBar
  const tabInfos = panel.tabs.map((t) => ({
    id: t.id,
    label: t.locationDisplay
      ? t.locationDisplay.split(/[\\/]/).filter(Boolean).pop() || t.locationDisplay
      : 'New Tab'
  }))

  return (
    <div
      className={`${styles.panel} ${isActive ? styles.active : ''}`}
      data-panel={panelId}
      data-active={isActive}
      data-location={tab.locationId ?? ''}
      data-view={viewMode}
      onClick={() => setActivePanel(panelId)}
    >
      {panel.tabs.length > 1 && (
        <TabBar
          tabs={tabInfos}
          activeTabId={panel.activeTabId}
          onSelectTab={(tabId) => switchTab(panelId, tabId)}
          onCloseTab={(tabId) => closeTab(panelId, tabId)}
          onNewTab={() => addTab(panelId)}
        />
      )}
      <div className={styles.locationBar}>
        <DriveBookmarkMenu
          currentLocation={tab.locationDisplay}
          currentLocationId={tab.locationId}
          currentPluginId={tab.pluginId}
          onNavigate={(path) => navigate(panelId, path)}
          onNavigatePlugin={(pluginId, locationId) =>
            usePanelStore.getState().navigateWithPlugin(panelId, pluginId, locationId)
          }
          isOpen={driveMenuOpen}
          onToggle={(open) => open ? openDriveMenu(panelId) : closeDriveMenu()}
        />
        <AddressBar
          panelId={panelId}
          location={tab.locationDisplay}
          segments={breadcrumbSegments}
          separator={breadcrumbSeparator(tab.pluginId, tab.locationId)}
          onNavigate={handleNavigateAddress}
          onSegmentClick={handleSegmentClick}
        />
      </div>
      {viewMode === 'brief' && (
        <>
          <ColumnHeaders sortConfig={tab.sortConfig} onSort={handleSort} />
          {tab.isLoading ? (
            <div className={styles.loading}>Loading...</div>
          ) : (
            <FileList
              panelId={panelId}
              pluginId={tab.pluginId}
              entries={displayEntries}
              cursorIndex={tab.cursorIndex}
              selectedIds={tab.selectedEntryIds}
              calculatingIds={tab.calculatingFolderIds}
              errorFolderIds={tab.errorFolderIds}
              isActive={isActive}
              renamingId={renamingEntryId}
              onCursorChange={(i) => setCursor(panelId, i)}
              onSelect={(id) => toggleSelect(panelId, id)}
              onActivate={handleEntryActivate}
              onStartRename={(entry) => {
                if (!isRenamableEntry(entry)) return
                usePanelStore.getState().startInlineRename(panelId, entry.id)
              }}
              onRenameCancel={() => usePanelStore.getState().clearInlineRename(panelId)}
              onRenameCommit={async (entry, newName) => {
                if (!newName || newName === entry.name) {
                  usePanelStore.getState().clearInlineRename(panelId)
                  return
                }
                const pluginId = tab.pluginId
                try {
                  const result = await window.api.plugins.executeOperation(pluginId, {
                    op: 'rename',
                    entry,
                    newName
                  })
                  usePanelStore.getState().clearInlineRename(panelId)
                  if (!result?.success) {
                    showToast(
                      'Rename failed: ' + friendlyError(result?.errors?.[0]?.message || 'the name could not be changed'),
                      { variant: 'error' }
                    )
                    return
                  }
                  await usePanelStore.getState().refresh(panelId)
                  // Position cursor on the renamed entry
                  const refreshedTab = usePanelStore.getState().getActiveTab(panelId)
                  const off = parentOffset(refreshedTab)
                  const newIdx = refreshedTab.entries.findIndex((e) => e.name === newName)
                  if (newIdx >= 0) {
                    usePanelStore.getState().setCursor(panelId, newIdx + off)
                  }
                } catch (err: any) {
                  usePanelStore.getState().clearInlineRename(panelId)
                  showToast('Rename failed: ' + friendlyError(err), { variant: 'error' })
                }
              }}
            />
          )}
          <QuickFilterBar panelId={panelId} />
          <StatusBar
            entries={tab.entries}
            selectedIds={tab.selectedEntryIds}
            locationId={tab.locationId}
            pluginId={tab.pluginId}
            extraDirCount={homeBookmarkEntries.length}
          />
        </>
      )}
      {viewMode === 'tree' && (
        <>
          <div style={{ height: 'var(--header-height)', background: 'var(--bg-header)', borderBottom: '1px solid var(--border-color)', flexShrink: 0 }} />
          <TreeView
            pluginId={tab.pluginId}
            locationId={tab.locationId}
            onNavigate={(loc) => navigate(panelId, loc)}
          />
        </>
      )}
      {viewMode === 'info' && (
        <>
          <div style={{ height: 'var(--header-height)', background: 'var(--bg-header)', borderBottom: '1px solid var(--border-color)', flexShrink: 0 }} />
          <InfoView
            pluginId={tab.pluginId}
            locationId={tab.locationId}
            locationDisplay={tab.locationDisplay}
          />
        </>
      )}
      {viewMode === 'quickview' && (
        <QuickViewBridge panelId={panelId} />
      )}
    </div>
  )
}
