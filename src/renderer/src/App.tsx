import React, { useCallback, useState, useEffect } from 'react'
import { DualPanel } from './components/panels/DualPanel'
import { FunctionKeyBar } from './components/layout/FunctionKeyBar'
import { CommandLine } from './components/layout/CommandLine'
import { MenuBar } from './components/layout/MenuBar'
// BottomStatusBar removed — each panel has its own status bar with disk space
import { OperationDialog, QueueButton } from './components/dialogs/OperationDialog'
import { SettingsDialog } from './components/dialogs/SettingsDialog'
import { SearchDialog } from './components/dialogs/SearchDialog'
import { MultiRename } from './components/dialogs/MultiRename'
import { DirCompare } from './components/dialogs/DirCompare'
import { ConfirmOperation } from './components/dialogs/ConfirmOperation'
import { ToastContainer, showToast } from './components/layout/Toast'
import { runUpdateCheck } from './utils/update-notifications'
import { useUpdateStore } from './stores/update-store'
import { NetworkConnections } from './components/dialogs/NetworkConnections'
import { PluginManagerDialog } from './components/dialogs/PluginManager'
import { SelectGroupDialog } from './components/dialogs/SelectGroupDialog'
import { MkdirDialog } from './components/dialogs/MkdirDialog'
import { AboutDialog } from './components/dialogs/AboutDialog'
import { useKeyboard } from './hooks/useKeyboard'
import { useFileOperations } from './hooks/useFileOperations'
import { useAppStore } from './stores/app-store'
import { usePanelStore, parentOffset, hasParentEntry } from './stores/panel-store'
import { useBookmarksStore } from './stores/bookmarks-store'
import { bookmarkDisplayEntries, getCursorDisplayEntry, isRenamableEntry } from './utils/display-entries'
import { useOperationsStore } from './stores/operations-store'
import { useSettingsStore, loadSettings } from './stores/settings-store'
import { loadBookmarks } from './stores/bookmarks-store'
import { initLayoutPersistence, restoreLayoutChrome } from './stores/layout-persistence'
import { registerCommands, dispatchCommand } from './commands/registry'
import { archiveExitTarget } from './utils/archive-path'
import { joinLocation } from '@shared/location-id'
import { panelCommands } from './commands/panel-commands'
import { CommandPalette } from './components/dialogs/CommandPalette'
import { supportsTrash } from './utils/trash'
import { useCommandLineStore } from './stores/command-line-store'
import type { Entry } from '@shared/types'

/** Prevents double startup update checks (React Strict Mode remounts). */
let startupUpdateCheckStarted = false

function App(): React.JSX.Element {
  const [mkdirDialog, setMkdirDialog] = useState(false)
  const [newFileDialog, setNewFileDialog] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [multiRenameEntries, setMultiRenameEntries] = useState<Entry[] | null>(null)
  const [multiRenamePluginId, setMultiRenamePluginId] = useState('')
  const [dirCompareOpen, setDirCompareOpen] = useState(false)
  const [networkDialogOpen, setNetworkDialogOpen] = useState(false)
  const [pluginManagerOpen, setPluginManagerOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [selectGroupMode, setSelectGroupMode] = useState<'select' | 'unselect' | null>(null)

  const { handleCopy, handleMove, handleCopyInPlace, handleDelete, handleDeletePermanent, handlePack, handleUnpack, pendingOp, confirmOperation, cancelOperation } = useFileOperations()

  // Load persisted user data from disk on first mount
  useEffect(() => {
    void loadSettings().then(() => {
      if (useSettingsStore.getState().showHiddenFiles) {
        void usePanelStore.getState().refreshAllPanels()
      }
    })
    loadBookmarks()
    return initLayoutPersistence()
  }, [])

  // Restore window-content chrome (splitRatio, view modes) once at boot (F-11);
  // panel directories restore per-panel in FilePanel. First launch also gets a
  // one-time pointer at the function-key bar (F-12).
  useEffect(() => {
    void restoreLayoutChrome()
    if (useSettingsStore.getState().firstRunHintShown) return
    const timer = setTimeout(() => {
      showToast('Welcome! The bar at the bottom maps F1–F10 to common actions — F1 opens Help.', {
        duration: 10000,
        variant: 'info'
      })
      useSettingsStore.getState().updateSettings({ firstRunHintShown: true })
    }, 1500)
    return () => clearTimeout(timer)
  }, [])

  // Auto-update: silent check → menu-bar badge only (never a toast for "available")
  useEffect(() => {
    const api = (window as any).api
    if (!api?.update) return

    const unsubscribe = api.update.onUpdateStatus((status: { type: string; data?: any }) => {
      useUpdateStore.getState().setFromStatus(status)
      if (status.type === 'error') {
        console.warn('[Updater]', status.data)
      }
    })

    // Never auto-download without the user clicking the badge; keep main in sync false
    // for the check path (optional setting still pre-downloads after check if enabled).
    let cancelled = false
    const timer = setTimeout(() => {
      if (cancelled || startupUpdateCheckStarted) return
      startupUpdateCheckStarted = true

      const shouldCheck = useSettingsStore.getState().autoCheckForUpdates
      const autoDl = useSettingsStore.getState().autoDownloadUpdates
      // Prefer manual install; only pre-download if user opted in (badge → ready)
      api.update.setAutoDownload?.(false)
      if (!shouldCheck) return

      void runUpdateCheck({ autoDownload: autoDl }).catch((err) => {
        console.warn('[Updater] startup check failed', err)
      })
    }, 2500)

    return () => {
      cancelled = true
      clearTimeout(timer)
      unsubscribe?.()
    }
  }, [])

  // Keep main process in sync with auto-download setting
  const autoDownload = useSettingsStore((s) => s.autoDownloadUpdates)
  useEffect(() => {
    const api = (window as any).api
    api?.update?.setAutoDownload?.(autoDownload)
  }, [autoDownload])

  // Apply saved theme on mount
  const theme = useSettingsStore((s) => s.theme)
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  const handleF7 = useCallback(() => {
    setMkdirDialog(true)
  }, [])

  const handleF7Submit = useCallback(async (name: string) => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)

    await window.api.plugins.executeOperation(tab.pluginId, {
      op: 'createDirectory',
      parentLocationId: tab.locationId!,
      name
    })
    setMkdirDialog(false)
    state.refresh(activePanel)
  }, [])

  // Shift+F4 — create an empty file (or open an existing one) in the editor.
  const handleNewFileSubmit = useCallback(async (name: string) => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)
    setNewFileDialog(false)
    if (!tab.locationId) return
    // Plugin-aware join: a generic path join mis-builds S3/SFTP ids.
    const id = joinLocation(tab.pluginId, tab.locationId, name)
    try {
      // Never truncate: an existing file is simply opened.
      if (!(await window.api.plugins.exists(tab.pluginId, id))) {
        const res = await window.api.util.saveEntryContent(tab.pluginId, id, '')
        if (!res.success) {
          showToast(`Could not create ${name}: ${res.error || 'unknown error'}`, { variant: 'error' })
          return
        }
        await state.refresh(activePanel)
        const fresh = usePanelStore.getState().getActiveTab(activePanel)
        const idx = fresh.entries.findIndex((e) => e.name === name)
        if (idx >= 0) usePanelStore.getState().setCursor(activePanel, idx + parentOffset(fresh))
      }
      window.api.util.openEditorWindow(tab.pluginId, id, name)
    } catch (err) {
      showToast(`Could not create ${name}: ${String(err)}`, { variant: 'error' })
    }
  }, [])

  const handleNewFile = useCallback(() => {
    const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
    if (!tab.locationId) {
      showToast('Open a folder first')
      return
    }
    setNewFileDialog(true)
  }, [])

  const getCursorEntry = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    const offset = parentOffset(tab)
    const idx = tab.cursorIndex - offset
    if (idx >= 0 && idx < tab.entries.length) {
      return tab.entries[idx]
    }
    return null
  }, [])

  const handleF2 = useCallback(() => {
    dispatchCommand('rename')
  }, [])

  const handleF3 = useCallback(() => {
    const entry = getCursorEntry()
    if (entry && !entry.isContainer) {
      const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
      window.api.util.openViewerWindow(tab.pluginId, entry.id, entry.name)
    }
  }, [getCursorEntry])

  const handleF4 = useCallback(() => {
    const entry = getCursorEntry()
    if (entry && !entry.isContainer) {
      const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
      window.api.util.openEditorWindow(tab.pluginId, entry.id, entry.name)
    }
  }, [getCursorEntry])

  const handleF9 = useCallback(() => {
    setSettingsOpen(true)
  }, [])

  const handleAltF7 = useCallback(() => {
    setSearchOpen(true)
  }, [])

  const handleCtrlM = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)
    let selected = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
    if (selected.length === 0) {
      selected = tab.entries.filter((e) => !e.isContainer)
    }
    if (selected.length > 0) {
      setMultiRenameEntries(selected)
      setMultiRenamePluginId(tab.pluginId)
    }
  }, [])

  const handleRename = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)
    const bookmarks = useBookmarksStore.getState().bookmarks
    const extras = tab.locationId === null ? bookmarkDisplayEntries(bookmarks) : []
    const entry = getCursorDisplayEntry(tab, extras)
    if (!entry || !isRenamableEntry(entry)) return
    state.startInlineRename(activePanel, entry.id)
  }, [])

  const handleCompare = useCallback(() => {
    setDirCompareOpen(true)
  }, [])

  // Activate entry (Enter / double-click) — handles archives from any plugin
  const handleActivateEntry = useCallback(async (entry: { id: string; isContainer: boolean; name?: string }) => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    if (entry.id === '__parent__') {
      handleGoUp()
      return
    }
    if (entry.isContainer) {
      usePanelStore.getState().navigate(activePanel, entry.id)
    } else {
      const isArchive = await window.api.util.isArchive(entry.id || entry.name || '')
      if (isArchive) {
        const archiveRef = tab.pluginId === 'local-filesystem'
          ? entry.id
          : `${tab.pluginId}:${entry.id}`
        usePanelStore.getState().navigateWithPlugin(activePanel, 'archive', `${archiveRef}::`)
      } else if (tab.pluginId === 'local-filesystem') {
        window.api.util.openFile(entry.id)
      }
    }
  }, [])

  // Go up — handles archives, network plugins, local filesystem
  const handleGoUp = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    if (tab.parentId !== null) {
      usePanelStore.getState().navigate(activePanel, tab.parentId)
    } else if (tab.pluginId === 'archive') {
      // Shared with FilePanel: knows every plugin's id grammar and nesting.
      const target = tab.locationId ? archiveExitTarget(tab.locationId) : null
      if (!target) return
      usePanelStore.getState().navigateWithPlugin(activePanel, target.pluginId, target.locationId)
    } else {
      usePanelStore.getState().navigate(activePanel, null)
    }
  }, [])

  useKeyboard({
    onActivate: handleActivateEntry,
    onGoUp: handleGoUp
  })

  const bottomBar = useSettingsStore((s) => s.bottomBar)
  const showCommandLine = useSettingsStore((s) => s.showCommandLine)
  const commandLineSummoned = useCommandLineStore((s) => s.summoned || s.output !== null)

  const handleCheckForUpdates = useCallback(async () => {
    const api = (window as any).api
    if (!api?.update?.checkForUpdates) {
      showToast('Update system not available', { variant: 'warning' })
      return
    }
    try {
      const autoDl = useSettingsStore.getState().autoDownloadUpdates
      // Available → badge only; toast only if already current (or error)
      await runUpdateCheck({ announceCurrent: true, autoDownload: autoDl })
    } catch {
      showToast('Failed to check for updates', { duration: 8000, variant: 'error' })
    }
  }, [])

  const handleAbout = useCallback(() => {
    setAboutOpen(true)
  }, [])

  // File ▸ Open — same semantics as Enter, including going up from the
  // parent row instead of silently doing nothing.
  const handleOpen = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    if (tab.cursorIndex === 0 && hasParentEntry(tab)) {
      handleGoUp()
      return
    }
    const entry = getCursorEntry()
    if (entry) void handleActivateEntry(entry)
  }, [getCursorEntry, handleActivateEntry, handleGoUp])

  // Ctrl+L — put the active panel's address bar into edit mode with the
  // path selected. AddressBar listens for this event (it owns edit state).
  const handleFocusAddressBar = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    window.dispatchEvent(new CustomEvent('commander:focus-address-bar', { detail: { panelId: activePanel } }))
  }, [])

  // Ctrl+C — copy the selected names to the clipboard (newline-separated).
  // Falls back to the cursor entry when nothing is selected.
  const handleCopyNames = useCallback(async () => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    let picked = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
    if (picked.length === 0) {
      const entry = getCursorEntry()
      if (entry) picked = [entry]
    }
    if (picked.length === 0) {
      showToast('Nothing selected')
      return
    }
    try {
      await navigator.clipboard.writeText(picked.map((e) => e.name).join('\n'))
      showToast(`Copied ${picked.length} name${picked.length === 1 ? '' : 's'}`, { variant: 'success', duration: 2000 })
    } catch {
      showToast('Could not copy to clipboard')
    }
  }, [getCursorEntry])

  // Register all commands so menu clicks, keyboard shortcuts, and context
  // menus share a single dispatch. Runs whenever any handler identity changes.
  useEffect(() => {
    const activePanel = (): 'left' | 'right' => useAppStore.getState().activePanel
    const panel = (): ReturnType<typeof usePanelStore.getState> => usePanelStore.getState()
    const app = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
    const settings = (): ReturnType<typeof useSettingsStore.getState> => useSettingsStore.getState()

    return registerCommands({
      view: handleF3,
      edit: handleF4,
      copy: handleCopy,
      move: handleMove,
      pack: handlePack,
      unpack: handleUnpack,
      mkdir: handleF7,
      delete: handleDelete,
      deletePermanent: handleDeletePermanent,
      copyInPlace: handleCopyInPlace,
      newFile: handleNewFile,
      commandPalette: () => setPaletteOpen(true),
      // Total Commander navigation (commands/panel-commands.ts).
      historyBack: panelCommands.historyBack,
      historyForward: panelCommands.historyForward,
      swapPanels: panelCommands.swapPanels,
      matchPanels: panelCommands.matchPanels,
      openInLeft: panelCommands.openInLeft,
      openInRight: panelCommands.openInRight,
      goRoot: panelCommands.goRoot,
      nextTab: panelCommands.nextTab,
      prevTab: panelCommands.prevTab,
      sortByName: panelCommands.sortByName,
      sortByExt: panelCommands.sortByExt,
      sortByDate: panelCommands.sortByDate,
      sortBySize: panelCommands.sortBySize,
      quickFilter: panelCommands.quickFilter,
      rename: handleRename,
      multiRename: handleCtrlM,
      search: handleAltF7,
      compare: handleCompare,
      settings: handleF9,
      // Panel-local commands.
      toggleHidden: () => panel().toggleHidden(activePanel()),
      refresh: () => panel().refresh(activePanel()),
      selectAll: () => panel().selectAll(activePanel()),
      deselectAll: () => panel().deselectAll(activePanel()),
      invertSelection: () => panel().invertSelection(activePanel()),
      selectSameExt: () => panel().selectSameExt(activePanel()),
      newTab: () => panel().addTab(activePanel()),
      closeTab: () => {
        const ap = activePanel()
        const tab = panel().getActiveTab(ap)
        panel().closeTab(ap, tab.id)
      },
      driveMenu: () => app().openDriveMenu(activePanel()),
      driveMenuLeft: () => app().openDriveMenu('left'),
      driveMenuRight: () => app().openDriveMenu('right'),
      viewBrief: () => app().setViewMode(activePanel(), 'brief'),
      viewTree: () => app().setViewMode(activePanel(), 'tree'),
      viewInfo: () => app().setViewMode(activePanel(), 'info'),
      viewQuickview: () => app().setViewMode(activePanel(), 'quickview'),
      toggleCommandLine: () => settings().updateSettings({ showCommandLine: !settings().showCommandLine }),
      // "Function Key Bar" in the View menu now acts as a toggle (unlike the other bottom bar setters).
      // This is because the bottom bar was originally a tri-state choice (fnkeys/status/none),
      // but 'status' mode currently has no extra UI (panel status bars are always present in brief mode).
      // Treating fn bar as toggle makes the menu more consistent with Command Line / Hidden toggles.
      setBottomFnkeys: () => {
        const current = settings().bottomBar;
        settings().updateSettings({ bottomBar: current === 'fnkeys' ? 'none' : 'fnkeys' });
      },
      setBottomStatus: () => settings().updateSettings({ bottomBar: 'status' }),
      selectGroup: () => setSelectGroupMode('select'),
      unselectGroup: () => setSelectGroupMode('unselect'),
      networkConnections: () => setNetworkDialogOpen(true),
      pluginManager: () => setPluginManagerOpen(true),
      quit: () => window.close(),
      open: handleOpen,
      focusAddressBar: handleFocusAddressBar,
      copyNames: handleCopyNames,
      cancel: cancelOperation,
      checkForUpdates: handleCheckForUpdates,
      about: handleAbout
    })
  }, [handleF3, handleF4, handleCopy, handleMove, handlePack, handleUnpack, handleF7, handleDelete, handleDeletePermanent, handleCopyInPlace, handleNewFile, handleRename, handleCtrlM, handleAltF7, handleCompare, handleF9, cancelOperation, handleCheckForUpdates, handleAbout, handleOpen, handleFocusAddressBar, handleCopyNames])

  const handleMenuAction = useCallback((action: string) => {
    dispatchCommand(action)
  }, [])

  return (
    <div className="appShell">
      <MenuBar onAction={handleMenuAction} />
      <DualPanel />
      {(showCommandLine || commandLineSummoned) && <CommandLine />}
      {bottomBar === 'fnkeys' && (
        <FunctionKeyBar
          onF1={handleAbout}
          onF2={handleF2}
          onF3={handleF3}
          onF4={handleF4}
          onF5={handleCopy}
          onF6={handleMove}
          onF7={handleF7}
          onF8={handleDelete}
          onF9={handleF9}
          onF10={() => dispatchCommand('quit')}
        />
      )}
      {/* 'status' mode: panel-level status bars handle this */}

      <OperationDialog />
      <QueueButton />
      <ToastContainer />

      {pendingOp && (
        <ConfirmOperation
          type={pendingOp.type}
          entries={pendingOp.entries}
          sourceDir={pendingOp.sourceDir}
          destDir={pendingOp.destDir}
          toTrash={
            pendingOp.type === 'delete' &&
            !pendingOp.permanent &&
            supportsTrash(pendingOp.sourcePluginId)
          }
          onConfirm={confirmOperation}
          onCancel={cancelOperation}
        />
      )}

      {mkdirDialog && (
        <MkdirDialog onClose={() => setMkdirDialog(false)} onSubmit={handleF7Submit} />
      )}
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      {newFileDialog && (
        <MkdirDialog
          title="New File"
          placeholder="File name"
          onClose={() => setNewFileDialog(false)}
          onSubmit={handleNewFileSubmit}
        />
      )}

      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}

      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}



      {searchOpen && (
        <SearchDialog
          searchRoot={
            usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
              .locationDisplay || ''
          }
          onClose={() => setSearchOpen(false)}
          onNavigateTo={(path) => {
            const activePanel = useAppStore.getState().activePanel
            usePanelStore.getState().navigate(activePanel, path)
          }}
        />
      )}

      {dirCompareOpen && (() => {
        const leftTab = usePanelStore.getState().getActiveTab('left')
        const rightTab = usePanelStore.getState().getActiveTab('right')
        return (
          <DirCompare
            leftPath={leftTab.locationDisplay}
            rightPath={rightTab.locationDisplay}
            leftEntries={leftTab.entries}
            rightEntries={rightTab.entries}
            onClose={() => setDirCompareOpen(false)}
            onSyncLeftToRight={(names) => {
              const entries = leftTab.entries.filter((e) => names.includes(e.name))
              if (entries.length > 0 && rightTab.locationId) {
                useOperationsStore.getState().enqueue({
                  type: 'copy',
                  sourceEntries: entries,
                  sourcePluginId: leftTab.pluginId,
                  destinationDisplay: rightTab.locationDisplay,
                  destinationLocationId: rightTab.locationId,
                  destinationPluginId: rightTab.pluginId
                })
              }
              setDirCompareOpen(false)
            }}
            onSyncRightToLeft={(names) => {
              const entries = rightTab.entries.filter((e) => names.includes(e.name))
              if (entries.length > 0 && leftTab.locationId) {
                useOperationsStore.getState().enqueue({
                  type: 'copy',
                  sourceEntries: entries,
                  sourcePluginId: rightTab.pluginId,
                  destinationDisplay: leftTab.locationDisplay,
                  destinationLocationId: leftTab.locationId,
                  destinationPluginId: leftTab.pluginId
                })
              }
              setDirCompareOpen(false)
            }}
          />
        )
      })()}

      {multiRenameEntries && (
        <MultiRename
          entries={multiRenameEntries}
          pluginId={multiRenamePluginId}
          onClose={() => setMultiRenameEntries(null)}
          onDone={() => {
            setMultiRenameEntries(null)
            usePanelStore.getState().refresh('left')
            usePanelStore.getState().refresh('right')
          }}
        />
      )}

      {pluginManagerOpen && (
        <PluginManagerDialog onClose={() => setPluginManagerOpen(false)} />
      )}

      {selectGroupMode && (
        <SelectGroupDialog
          mode={selectGroupMode}
          onConfirm={(pattern) => {
            const ap = useAppStore.getState().activePanel
            if (selectGroupMode === 'select') {
              usePanelStore.getState().selectGroup(ap, pattern)
            } else {
              usePanelStore.getState().unselectGroup(ap, pattern)
            }
            setSelectGroupMode(null)
          }}
          onCancel={() => setSelectGroupMode(null)}
        />
      )}


      {networkDialogOpen && (
        <NetworkConnections
          onClose={() => setNetworkDialogOpen(false)}
          onConnected={(pluginId, locationId) => {
            setNetworkDialogOpen(false)
            const activePanel = useAppStore.getState().activePanel
            usePanelStore.getState().navigateWithPlugin(activePanel, pluginId, locationId)
          }}
        />
      )}
    </div>
  )
}

export default App
