import React, { useCallback, useState, useEffect } from 'react'
import { showNativeProperties } from './utils/native-properties'
import { DualPanel } from './components/panels/DualPanel'
import { FunctionKeyBar } from './components/layout/FunctionKeyBar'
import { CommandLine } from './components/layout/CommandLine'
import { MenuBar } from './components/layout/MenuBar'
// BottomStatusBar removed — each panel has its own status bar with disk space
import { OperationDialog, QueueButton } from './components/dialogs/OperationDialog'
import { SettingsDialog } from './components/dialogs/SettingsDialog'
import { SearchDialog } from './components/dialogs/SearchDialog'
import { MultiRename } from './components/dialogs/MultiRename'
import { DirCompare, compareBlocker, compareListing, syncSourceEntries } from './components/dialogs/DirCompare'
import { ConfirmOperation } from './components/dialogs/ConfirmOperation'
import { ToastContainer, showToast } from './components/layout/Toast'
import { runUpdateCheck } from './utils/update-notifications'
import { useUpdateStore } from './stores/update-store'
import { NetworkConnections } from './components/dialogs/NetworkConnections'
import { PluginManagerDialog } from './components/dialogs/PluginManager'
import { SelectGroupDialog } from './components/dialogs/SelectGroupDialog'
import { MkdirDialog } from './components/dialogs/MkdirDialog'
import { AboutDialog } from './components/dialogs/AboutDialog'
import { useKeyboard, canMarkIn } from './hooks/useKeyboard'
import { useFileOperations } from './hooks/useFileOperations'
import { useAppStore } from './stores/app-store'
import { usePanelStore, parentOffset, hasParentEntry, homeBookmarks } from './stores/panel-store'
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
import { friendlyError } from './utils/friendly-error'
import { Modal } from './components/primitives/Modal'
import dialogStyles from './styles/dialogs.module.css'
import { cmdlineCommands } from './commands/cmdline-commands'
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
  const [multiRenameSiblings, setMultiRenameSiblings] = useState<string[]>([])
  const [dirCompareOpen, setDirCompareOpen] = useState(false)
  const [networkDialogOpen, setNetworkDialogOpen] = useState(false)
  const [pluginManagerOpen, setPluginManagerOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [selectGroupMode, setSelectGroupMode] = useState<'select' | 'unselect' | null>(null)
  const [quitConfirmOpen, setQuitConfirmOpen] = useState(false)

  const { handleCopy, handleMove, handleCopyInPlace, handleDelete, handleDeletePermanent, handlePack, handleUnpack, pendingOp, confirmOperation, cancelOperation } = useFileOperations()

  // Load persisted user data from disk on first mount
  useEffect(() => {
    let welcomeTimer: ReturnType<typeof setTimeout> | null = null
    let disposed = false
    void loadSettings().then(() => {
      if (useSettingsStore.getState().showHiddenFiles) {
        void usePanelStore.getState().refreshAllPanels()
      }
      // First launch gets a one-time pointer at the function-key bar (F-12).
      // Decided only now: before the settings file is read the flag is still
      // its default (false), which made the hint show on every launch.
      if (disposed || useSettingsStore.getState().firstRunHintShown) return
      welcomeTimer = setTimeout(() => {
        showToast('Welcome! The bar at the bottom maps F1–F10 to common actions — F1 opens Help.', {
          duration: 10000,
          variant: 'info'
        })
        useSettingsStore.getState().updateSettings({ firstRunHintShown: true })
      }, 1500)
    })
    loadBookmarks()
    const disposeLayout = initLayoutPersistence()
    return () => {
      disposed = true
      if (welcomeTimer) clearTimeout(welcomeTimer)
      disposeLayout()
    }
  }, [])

  // Restore window-content chrome (splitRatio, view modes) once at boot (F-11);
  // panel directories restore per-panel in FilePanel.
  useEffect(() => {
    void restoreLayoutChrome()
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

  /** Put the cursor of `panelId` on the row named `name` (after a refresh). */
  const placeCursorOn = useCallback((panelId: 'left' | 'right', name: string): boolean => {
    const fresh = usePanelStore.getState().getActiveTab(panelId)
    const idx = fresh.entries.findIndex((e) => e.name === name)
    if (idx < 0) return false
    usePanelStore.getState().setCursor(panelId, idx + parentOffset(fresh))
    return true
  }, [])

  const handleF7 = useCallback(() => {
    // The "Filesystems" home page has no folder to create anything in.
    const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
    if (!tab.locationId) {
      showToast('Open a folder first')
      return
    }
    setMkdirDialog(true)
  }, [])

  // F7 — every way this can fail says so; on success (and when the folder
  // was already there) the cursor lands on the folder, like Total Commander.
  const handleF7Submit = useCallback(async (rawName: string) => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)
    if (!tab.locationId) {
      setMkdirDialog(false)
      showToast('Open a folder first')
      return
    }
    // `a/b/c` creates the chain; "." / ".." are never folder names.
    const segments = rawName.split(/[\\/]+/).map((seg) => seg.trim()).filter((seg) => seg !== '')
    if (segments.length === 0) return
    if (segments.some((seg) => seg === '.' || seg === '..')) {
      showToast(`"${rawName}" is not a valid folder name`, { variant: 'error' })
      return // dialog stays open for a correction
    }
    const name = segments.join('/')
    const first = segments[0]
    try {
      // Something with that name already there: a folder gets the cursor,
      // a file is an error — neither is silently "created".
      const firstId = joinLocation(tab.pluginId, tab.locationId, first)
      const existing = await window.api.plugins.statEntry(tab.pluginId, firstId).catch(() => null)
      if (existing && segments.length === 1) {
        if (existing.isDirectory) {
          setMkdirDialog(false)
          await state.refresh(activePanel)
          const shown = placeCursorOn(activePanel, first)
          showToast(
            shown ? `Folder "${first}" already exists` : `Folder "${first}" already exists (hidden)`
          )
        } else {
          showToast(`A file named "${first}" already exists`, { variant: 'error' })
        }
        return
      }
      if (existing && !existing.isDirectory) {
        showToast(`A file named "${first}" is in the way`, { variant: 'error' })
        return
      }
      const result = await window.api.plugins.executeOperation(tab.pluginId, {
        op: 'createDirectory',
        parentLocationId: tab.locationId,
        name
      })
      if (!result?.success) {
        showToast(
          `Could not create "${name}": ${friendlyError(result?.errors?.[0]?.message || 'the folder was not created')}`,
          { variant: 'error', duration: 6000 }
        )
        return
      }
      setMkdirDialog(false)
      await state.refresh(activePanel)
      if (!placeCursorOn(activePanel, first)) {
        // Created but not listed: a dot-folder with hidden files off, or a
        // name the quick filter hides.
        showToast(`Created "${name}" (not shown in the current view)`)
      }
    } catch (err) {
      showToast(`Could not create "${name}": ${friendlyError(err)}`, { variant: 'error', duration: 6000 })
    }
  }, [placeCursorOn])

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
          showToast(`Could not create ${name}: ${friendlyError(res.error || 'unknown error')}`, { variant: 'error' })
          return
        }
        await state.refresh(activePanel)
        placeCursorOn(activePanel, name)
      } else {
        const info = await window.api.plugins.statEntry(tab.pluginId, id).catch(() => null)
        if (info?.isDirectory) {
          // A folder of that name: nothing to edit — show it instead.
          placeCursorOn(activePanel, name)
          showToast(`"${name}" is a folder`, { variant: 'error' })
          return
        }
        placeCursorOn(activePanel, name)
      }
      window.api.util.openEditorWindow(tab.pluginId, id, name)
    } catch (err) {
      showToast(`Could not create ${name}: ${friendlyError(err)}`, { variant: 'error' })
    }
  }, [placeCursorOn])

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
    // Drives / bookmarks on the home page are not renamable entries.
    if (!tab.locationId) {
      showToast('Open a folder first')
      return
    }
    let selected = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
    if (selected.length === 0) {
      // Nothing marked: the file under the cursor, like every other command —
      // never the whole folder behind the user's back.
      const under = tab.entries[tab.cursorIndex - parentOffset(tab)]
      if (!under) {
        showToast('Nothing selected')
        return
      }
      selected = [under]
    }
    if (selected.length > 0) {
      setMultiRenameEntries(selected)
      setMultiRenamePluginId(tab.pluginId)
      // Every name in the folder (also rows a quick filter hides), so the
      // preview can flag a new name that is already taken.
      setMultiRenameSiblings((tab.unfilteredEntries ?? tab.entries).map((e) => e.name))
    }
  }, [])

  const handleRename = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const state = usePanelStore.getState()
    const tab = state.getActiveTab(activePanel)
    const bookmarks = useBookmarksStore.getState().bookmarks
    const extras = tab.locationId === null ? bookmarkDisplayEntries(homeBookmarks(tab, bookmarks)) : []
    const entry = getCursorDisplayEntry(tab, extras)
    if (!entry || !isRenamableEntry(entry)) return
    state.startInlineRename(activePanel, entry.id)
  }, [])

  const handleCompare = useCallback(() => {
    const store = usePanelStore.getState()
    const blocker = compareBlocker(store.getActiveTab('left'), store.getActiveTab('right'))
    if (blocker) {
      showToast(blocker)
      return
    }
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
        // Non-empty result: something the user should know (e.g. an archive
        // format the app cannot browse, handed to the system app instead).
        void window.api.util.openFile(entry.id).then((note) => {
          if (note) showToast(note)
        })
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

  // F10 / File ▸ Quit / the key-bar button. Asks only when closing would cut
  // off a file operation that is still running or queued.
  const handleQuit = useCallback(() => {
    const busy = useOperationsStore
      .getState()
      .operations.some((o) => o.status === 'running' || o.status === 'enumerating' || o.status === 'queued')
    if (busy) setQuitConfirmOpen(true)
    else window.close()
  }, [])

  // Search ▸ "go to file": open the folder and put the cursor on the file.
  // The dialog passes a path; when it is a file's path (or a name comes with
  // it) the cursor lands on that file instead of staying on "..".
  const handleSearchNavigate = useCallback(async (path: string, fileName?: string) => {
    const activePanel = useAppStore.getState().activePanel
    const store = usePanelStore.getState()
    let dir = path
    let name = fileName
    if (!name) {
      const pluginId = store.getActiveTab(activePanel).pluginId
      const info = await window.api.plugins.statEntry(pluginId, path).catch(() => null)
      if (info && !info.isDirectory) {
        const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
        if (cut >= 0) {
          name = path.slice(cut + 1)
          dir = path.slice(0, cut) || path.slice(0, 1)
        }
      }
    }
    await store.navigate(activePanel, dir)
    if (name) usePanelStore.getState().setCursorToName(activePanel, name)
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

  const handleProperties = useCallback(async () => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    // Cursor item first; with no cursor item, a single selection.
    let entry = getCursorEntry()
    if (!entry) {
      const picked = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
      if (picked.length === 1) entry = picked[0]
    }
    if (!entry) {
      showToast('Nothing selected')
      return
    }
    const msg = await showNativeProperties(tab.pluginId, entry.id)
    if (msg) showToast(msg)
  }, [getCursorEntry])

  // Register all commands so menu clicks, keyboard shortcuts, and context
  // menus share a single dispatch. Runs whenever any handler identity changes.
  useEffect(() => {
    const activePanel = (): 'left' | 'right' => useAppStore.getState().activePanel
    const panel = (): ReturnType<typeof usePanelStore.getState> => usePanelStore.getState()
    const app = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
    const canMark = (): boolean => canMarkIn(panel().getActiveTab(activePanel()))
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
      // Command line (see commands/cmdline-commands.ts).
      focusCommandLine: cmdlineCommands.focusCommandLine,
      cmdlinePasteName: cmdlineCommands.cmdlinePasteName,
      cmdlinePastePath: cmdlineCommands.cmdlinePastePath,
      cmdlinePasteDir: cmdlineCommands.cmdlinePasteDir,
      cmdlineHistory: cmdlineCommands.cmdlineHistory,
      // Panel-local commands.
      toggleHidden: () => panel().toggleHidden(activePanel()),
      refresh: () => panel().refresh(activePanel()),
      // The Filesystems page lists drives and bookmarks: nothing there can
      // be marked (no operation could use it), so marking commands are off.
      selectAll: () => { if (canMark()) panel().selectAll(activePanel()) },
      deselectAll: () => panel().deselectAll(activePanel()),
      invertSelection: () => { if (canMark()) panel().invertSelection(activePanel()) },
      selectSameExt: () => { if (canMark()) panel().selectSameExt(activePanel()) },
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
      // Ctrl+Q: the OPPOSITE panel becomes the viewer (and toggles back).
      viewQuickview: () => app().toggleQuickView(),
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
      selectGroup: () => { if (canMark()) setSelectGroupMode('select') },
      unselectGroup: () => setSelectGroupMode('unselect'),
      networkConnections: () => setNetworkDialogOpen(true),
      pluginManager: () => setPluginManagerOpen(true),
      quit: handleQuit,
      open: handleOpen,
      focusAddressBar: handleFocusAddressBar,
      copyNames: handleCopyNames,
      properties: handleProperties,
      cancel: cancelOperation,
      checkForUpdates: handleCheckForUpdates,
      about: handleAbout
    })
  }, [handleF3, handleF4, handleCopy, handleMove, handlePack, handleUnpack, handleF7, handleDelete, handleDeletePermanent, handleCopyInPlace, handleNewFile, handleRename, handleCtrlM, handleAltF7, handleCompare, handleF9, cancelOperation, handleCheckForUpdates, handleAbout, handleOpen, handleFocusAddressBar, handleCopyNames, handleQuit, handleProperties])

  const handleMenuAction = useCallback((action: string) => {
    dispatchCommand(action)
  }, [])

  return (
    <div className="appShell">
      <MenuBar onAction={handleMenuAction} />
      <DualPanel />
      {showCommandLine && <CommandLine />}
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
          title={pendingOp.title}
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
          onNavigateTo={(path: string, fileName?: string) => {
            void handleSearchNavigate(path, fileName)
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
            leftEntries={compareListing(leftTab)}
            rightEntries={compareListing(rightTab)}
            onClose={() => setDirCompareOpen(false)}
            onSyncLeftToRight={(names) => {
              const entries = syncSourceEntries(leftTab, rightTab, names)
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
              const entries = syncSourceEntries(rightTab, leftTab, names)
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
          siblingNames={multiRenameSiblings}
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

      {quitConfirmOpen && (
        <Modal
          id="quit-confirm"
          onClose={() => setQuitConfirmOpen(false)}
          title="Quit"
          width={380}
          footer={
            <>
              <button
                className={`${dialogStyles.btn} ${dialogStyles.btnSecondary}`}
                autoFocus
                onClick={() => setQuitConfirmOpen(false)}
              >
                Keep running
              </button>
              <button
                className={`${dialogStyles.btn} ${dialogStyles.btnDanger}`}
                onClick={() => window.close()}
              >
                Quit anyway
              </button>
            </>
          }
        >
          <p className={dialogStyles.settingsHint}>
            File operations are still in progress. Quitting now stops them part-way.
          </p>
        </Modal>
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
