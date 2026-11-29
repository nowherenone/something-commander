import { create } from 'zustand'
import type { Entry, ColumnDefinition } from '@shared/types'
import { type SortConfig, sortEntries } from '../utils/sort'
import { isArchivePath, parseArchivePath } from '../utils/archive-path'
import { hasArchiveExtension, isRemoteArchiveRef, parseRemoteArchiveRef } from '@shared/location-id'
import { getExtension } from '../utils/entry-helpers'
import { buildDirView, findEntryIndexByName, findReturnCursor } from './panel-store-helpers'
import { showToast } from '../components/layout/Toast'
import { useSettingsStore } from './settings-store'
import { useBookmarksStore, type Bookmark } from './bookmarks-store'
import { friendlyError } from '../utils/friendly-error'

function showHiddenFiles(): boolean {
  return useSettingsStore.getState().showHiddenFiles
}

const DEFAULT_PLUGIN = 'local-filesystem'

/** Whether a ".." entry is shown — always true except at home (locationId === null) */
export function hasParentEntry(tab: TabState): boolean {
  return tab.locationId !== null
}

/** Offset for cursor index: 1 if ".." row exists, 0 otherwise */
export function parentOffset(tab: TabState): number {
  return hasParentEntry(tab) ? 1 : 0
}

/**
 * Rows the panel draws after `tab.entries`: the bookmarks listed on the home
 * page. They are display-only rows, but the cursor must be able to reach them.
 */
export function extraRowCount(tab: TabState): number {
  return homeBookmarks(tab).length
}

/**
 * The bookmarks the home page lists under the drives for this tab: none inside
 * a folder, and only the ones matching the quick filter while one is active —
 * the filter narrows every row on screen, not just the drives.
 */
export function homeBookmarks(
  tab: Pick<TabState, 'locationId' | 'filter'>,
  bookmarks: ReadonlyArray<Bookmark> = useBookmarksStore.getState().bookmarks
): Bookmark[] {
  if (tab.locationId !== null) return []
  const filter = (tab.filter ?? '').toLowerCase()
  return filter ? bookmarks.filter((b) => b.name.toLowerCase().includes(filter)) : [...bookmarks]
}

/**
 * The nearest folder at or above `dir` that still exists on the local
 * filesystem, or null when not even the root answers.
 */
export async function nearestExistingLocalDir(dir: string): Promise<string | null> {
  const exists = (p: string): Promise<boolean> =>
    window.api.plugins.exists(DEFAULT_PLUGIN, p).catch(() => false)
  let current = dir
  for (let i = 0; i < 64; i++) {
    if (await exists(current)) return current
    const parent = current.replace(/[\\/]+[^\\/]+[\\/]*$/, '')
    const next =
      parent === '' && current.startsWith('/')
        ? '/'
        : /^[A-Za-z]:$/.test(parent)
          ? parent + '\\'
          : parent
    if (!next || next === current) return null
    current = next
  }
  return null
}

/** Highest cursor index the panel can show for this tab. */
export function maxCursorIndex(tab: TabState): number {
  return Math.max(0, tab.entries.length + extraRowCount(tab) - 1 + parentOffset(tab))
}

let tabIdCounter = 0
function nextTabId(): string {
  return `tab-${++tabIdCounter}`
}

export interface TabState {
  id: string
  pluginId: string
  locationId: string | null
  locationDisplay: string
  entries: Entry[]
  parentId: string | null
  extraColumns: ColumnDefinition[]
  selectedEntryIds: Set<string>
  calculatingFolderIds: Set<string>
  cursorIndex: number
  sortConfig: SortConfig
  showHidden: boolean
  isLoading: boolean
  error: string | null
  errorFolderIds: Set<string>
  renamingEntryId: string | null
  /** Visited locations, oldest first (Alt+Left / Alt+Right). */
  history: HistoryEntry[]
  historyIndex: number
  /** Quick filter (Ctrl+S): `entries` holds only names containing this text. */
  filter: string
  /** The full listing while a filter is active; null otherwise. */
  unfilteredEntries: Entry[] | null
}

export interface HistoryEntry {
  pluginId: string
  locationId: string | null
}

const HISTORY_MAX = 50
/**
 * Which panel holds a tab *now*. A navigation is async; by the time its
 * listing arrives Ctrl+U may have moved the tab to the other side, and the
 * result must follow the tab rather than land in whatever sits there instead.
 */
function panelOfTab(
  state: { left: PanelSlice; right: PanelSlice },
  tabId: string,
  fallback: 'left' | 'right'
): 'left' | 'right' {
  if (state.left.tabs.some((t) => t.id === tabId)) return 'left'
  if (state.right.tabs.some((t) => t.id === tabId)) return 'right'
  return fallback
}

/** Latest navigation per tab: a slow earlier listing must not overwrite a later one. */
const navSeq = new Map<string, number>()
function beginNavigation(tabId: string): () => boolean {
  const seq = (navSeq.get(tabId) ?? 0) + 1
  navSeq.set(tabId, seq)
  return () => navSeq.get(tabId) === seq
}

/**
 * The row the cursor was on when a tab last LEFT a location, by entry name.
 * Alt+Left / Alt+Right put the cursor back there (Total Commander remembers
 * the position per visited folder), when the place you came from is not in
 * the listing.
 */
const leftCursorNames = new Map<string, string>()
function cursorMemoryKey(tabId: string, pluginId: string, locationId: string | null): string {
  return `${tabId}\u0000${pluginId}\u0000${locationId ?? ''}`
}
function rememberCursorOnLeave(tab: TabState): void {
  const key = cursorMemoryKey(tab.id, tab.pluginId, tab.locationId)
  const entry = tab.entries[tab.cursorIndex - parentOffset(tab)]
  if (entry) leftCursorNames.set(key, entry.name)
  else leftCursorNames.delete(key)
}
/** Before a tab shows `pluginId:locationId`, note where its cursor was in the place it leaves. */
function rememberLeaving(
  state: { left: PanelSlice; right: PanelSlice },
  tabId: string,
  pluginId: string,
  locationId: string | null
): void {
  const tab = [...state.left.tabs, ...state.right.tabs].find((t) => t.id === tabId)
  if (!tab || (tab.pluginId === pluginId && tab.locationId === locationId)) return
  rememberCursorOnLeave(tab)
}
function rememberedCursorName(tabId: string, pluginId: string, locationId: string | null): string | null {
  return leftCursorNames.get(cursorMemoryKey(tabId, pluginId, locationId)) ?? null
}
/** Test hook: forget every remembered cursor. */
export function resetCursorMemory(): void {
  leftCursorNames.clear()
}

/** Record a visit: drops any "forward" tail, skips a repeat of the current spot. */
export function pushHistory(
  tab: Pick<TabState, 'history' | 'historyIndex'>,
  visit: HistoryEntry
): Pick<TabState, 'history' | 'historyIndex'> {
  const past = tab.history ?? []
  const index = tab.historyIndex ?? past.length - 1
  const current = past[index]
  if (current && current.pluginId === visit.pluginId && current.locationId === visit.locationId) {
    return { history: past, historyIndex: index }
  }
  const history = [...past.slice(0, index + 1), visit].slice(-HISTORY_MAX)
  return { history, historyIndex: history.length - 1 }
}

export function matchesFilter(entry: Entry, filter: string): boolean {
  return entry.name.toLowerCase().includes(filter.toLowerCase())
}

function createInitialTab(): TabState {
  return {
    id: nextTabId(),
    pluginId: DEFAULT_PLUGIN,
    locationId: null,
    locationDisplay: '',
    entries: [],
    parentId: null,
    extraColumns: [],
    selectedEntryIds: new Set(),
    calculatingFolderIds: new Set(),
    cursorIndex: 0,
    sortConfig: { field: 'name', direction: 'asc' },
    showHidden: false,
    isLoading: false,
    error: null,
    errorFolderIds: new Set(),
    renamingEntryId: null,
    history: [],
    historyIndex: -1,
    filter: '',
    unfilteredEntries: null
  }
}

interface PanelSlice {
  tabs: TabState[]
  activeTabId: string
}

function createInitialPanel(): PanelSlice {
  const tab = createInitialTab()
  return {
    tabs: [tab],
    activeTabId: tab.id
  }
}

function getActiveTab(panel: PanelSlice): TabState {
  return panel.tabs.find((t) => t.id === panel.activeTabId) || panel.tabs[0]
}

function updateTab(panel: PanelSlice, tabId: string, updater: (tab: TabState) => TabState): PanelSlice {
  return {
    ...panel,
    tabs: panel.tabs.map((t) => (t.id === tabId ? updater(t) : t))
  }
}

interface PanelStoreState {
  left: PanelSlice
  right: PanelSlice

  // Tab management
  addTab: (panelId: 'left' | 'right') => void
  closeTab: (panelId: 'left' | 'right', tabId: string) => void
  switchTab: (panelId: 'left' | 'right', tabId: string) => void

  // Navigation & data
  navigate: (panelId: 'left' | 'right', locationId: string | null) => Promise<void>
  navigateWithPlugin: (
    panelId: 'left' | 'right',
    pluginId: string,
    locationId: string | null,
    /**
     * `recordHistory: false` when replaying history (Alt+Left / Alt+Right).
     * `silent: true` shows no error toast on failure (the caller reports it).
     */
    opts?: { recordHistory?: boolean; silent?: boolean }
  ) => Promise<void>
  refresh: (panelId: 'left' | 'right') => Promise<void>
  refreshAllPanels: () => Promise<void>
  setSort: (panelId: 'left' | 'right', config: SortConfig) => void
  toggleHidden: (panelId: 'left' | 'right') => void
  setCursor: (panelId: 'left' | 'right', index: number) => void
  /** Put the cursor on the entry called `name` in the active tab; no-op if absent. */
  setCursorToName: (panelId: 'left' | 'right', name: string) => void
  /** Alt+Left / Alt+Right: step through the tab's visited locations. */
  goBack: (panelId: 'left' | 'right') => Promise<void>
  goForward: (panelId: 'left' | 'right') => Promise<void>
  /** Ctrl+S quick filter; an empty string clears it. */
  setFilter: (panelId: 'left' | 'right', filter: string) => void
  /** Ctrl+U: exchange what the two panels show. */
  swapPanels: () => void
  nextTab: (panelId: 'left' | 'right', step: 1 | -1) => void

  // Selection
  toggleSelect: (panelId: 'left' | 'right', entryId: string) => void
  spaceSelect: (panelId: 'left' | 'right', entryIndex: number) => void
  updateEntrySize: (panelId: 'left' | 'right', entryId: string, size: number) => void
  cancelFolderCalculations: (panelId: 'left' | 'right') => void
  selectRange: (panelId: 'left' | 'right', from: number, to: number) => void
  selectAll: (panelId: 'left' | 'right') => void
  deselectAll: (panelId: 'left' | 'right') => void
  /** Drop the whole selection of the active tab (same as deselectAll). */
  clearSelection: (panelId: 'left' | 'right') => void
  invertSelection: (panelId: 'left' | 'right') => void
  selectGroup: (panelId: 'left' | 'right', pattern: string) => void
  unselectGroup: (panelId: 'left' | 'right', pattern: string) => void
  selectSameExt: (panelId: 'left' | 'right') => void

  // Inline rename (F2)
  startInlineRename: (panelId: 'left' | 'right', entryId: string) => void
  clearInlineRename: (panelId: 'left' | 'right') => void

  // Helpers
  getActiveTab: (panelId: 'left' | 'right') => TabState
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

async function stepHistory(
  get: () => PanelStoreState,
  set: (partial: Partial<PanelStoreState>) => void,
  panelId: 'left' | 'right',
  step: 1 | -1
): Promise<void> {
  const tab = getActiveTab(get()[panelId])
  const target = tab.history?.[tab.historyIndex + step]
  if (!target) return
  await get().navigateWithPlugin(panelId, target.pluginId, target.locationId, {
    recordHistory: false
  })
  // Move the pointer only if we actually arrived (a vanished folder stays put).
  const after = getActiveTab(get()[panelId])
  if (after.id === tab.id && after.pluginId === target.pluginId && after.locationId === target.locationId) {
    set({
      [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
        ...t,
        historyIndex: tab.historyIndex + step
      }))
    })
  }
}

export const usePanelStore = create<PanelStoreState>((set, get) => ({
  left: createInitialPanel(),
  right: createInitialPanel(),

  getActiveTab: (panelId) => getActiveTab(get()[panelId]),

  addTab: (panelId) => {
    const panel = get()[panelId]
    const currentTab = getActiveTab(panel)
    const newTab: TabState = {
      ...createInitialTab(),
      pluginId: currentTab.pluginId,
      locationId: currentTab.locationId,
      locationDisplay: currentTab.locationDisplay,
      // The new tab starts unfiltered, so it must get the whole listing.
      entries: currentTab.unfilteredEntries ?? currentTab.entries,
      parentId: currentTab.parentId,
      sortConfig: currentTab.sortConfig,
      showHidden: currentTab.showHidden,
      history: currentTab.history,
      historyIndex: currentTab.historyIndex
    }
    set({
      [panelId]: {
        tabs: [...panel.tabs, newTab],
        activeTabId: newTab.id
      }
    })
  },

  closeTab: (panelId, tabId) => {
    const panel = get()[panelId]
    if (panel.tabs.length <= 1) return
    const newTabs = panel.tabs.filter((t) => t.id !== tabId)
    const newActiveId =
      panel.activeTabId === tabId
        ? newTabs[Math.max(0, panel.tabs.findIndex((t) => t.id === tabId) - 1)].id
        : panel.activeTabId
    set({
      [panelId]: {
        tabs: newTabs,
        activeTabId: newActiveId
      }
    })
  },

  switchTab: (panelId, tabId) => {
    set({
      [panelId]: {
        ...get()[panelId],
        activeTabId: tabId
      }
    })
  },

  navigate: async (panelId, locationId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const previousLocationId = tab.locationId

    // Auto-detect archive paths and redirect to navigateWithPlugin
    // Only do this from local-filesystem — other plugins (smb, sftp, s3) use :: as their own separator
    if (
      locationId &&
      tab.pluginId === 'local-filesystem' &&
      isArchivePath(locationId) &&
      // A real folder may legally be called "Foo::Bar" — only an archive file
      // in front of the `::` makes this an archive location.
      hasArchiveExtension(locationId.slice(0, locationId.indexOf('::')))
    ) {
      return get().navigateWithPlugin(panelId, 'archive', locationId)
    }

    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, isLoading: true, error: null })) })
    const isLatest = beginNavigation(tab.id)

    try {
      const result = await window.api.plugins.readDirectory(tab.pluginId, locationId)
      if (!isLatest()) return
      const currentTab = getActiveTab(get()[panelId])

      const view = buildDirView(result, {
        showHidden: showHiddenFiles(),
        sortConfig: currentTab.sortConfig,
        hasParentRow: locationId !== null,
        findCursor: (entries) => findReturnCursor(entries, previousLocationId)
      })

      rememberLeaving(get(), tab.id, tab.pluginId, locationId)
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          ...view,
          showHidden: showHiddenFiles(),
          locationId,
          locationDisplay: result.location,
          selectedEntryIds: new Set(),
          calculatingFolderIds: new Set(),
          isLoading: false,
          error: null,
          renamingEntryId: null,
          filter: '',
          unfilteredEntries: null,
          ...pushHistory(t, { pluginId: t.pluginId, locationId })
        }))
      })

      window.api.store.set(`panel-${panelId}-state`, { pluginId: tab.pluginId, locationId: locationId || '' })
    } catch (err) {
      if (!isLatest()) return
      // Don't replace current view — stay where we are, mark the folder as error
      // (a *file* is not a broken folder, so "not a folder" marks nothing).
      const errorSet = new Set(getActiveTab(get()[panelId]).errorFolderIds)
      const notAFolder = /ENOTDIR/.test(err instanceof Error ? err.message : String(err))
      if (locationId && !notAFolder) errorSet.add(locationId)
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          isLoading: false,
          error: null,
          errorFolderIds: errorSet
        }))
      })
      showToast(friendlyError(err), { variant: 'error', duration: 8000 })
    }
  },

  navigateWithPlugin: async (panelId, pluginId, locationId, opts) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const previousLocationId = tab.locationId

    // Only show loading — keep plugin/location/entries until readDirectory succeeds.
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        isLoading: true,
        error: null
      }))
    })
    const isLatest = beginNavigation(tab.id)

    try {
      const result = await window.api.plugins.readDirectory(pluginId, locationId)
      if (!isLatest()) return
      const currentTab = getActiveTab(get()[panelId])

      // When exiting an archive, previousLocationId is "path::" — strip to match
      // the archive file in the parent listing.
      // A nested archive is referenced as "archive:<outer>::inner.zip": the
      // row in the parent listing has the inner entry's id, not the ref.
      const archiveRef = previousLocationId && isArchivePath(previousLocationId)
        ? parseArchivePath(previousLocationId).archive
        : null
      const searchId = archiveRef
        ? isRemoteArchiveRef(archiveRef) ? parseRemoteArchiveRef(archiveRef).entryId : archiveRef
        : previousLocationId

      // History steps (Alt+Left / Alt+Right) also fall back to the row the
      // cursor was on when this place was last left.
      const remembered =
        opts?.recordHistory === false ? rememberedCursorName(tab.id, pluginId, locationId) : null
      const view = buildDirView(result, {
        showHidden: showHiddenFiles(),
        sortConfig: currentTab.sortConfig,
        hasParentRow: locationId !== null,
        findCursor: (entries) => findReturnCursor(entries, searchId, remembered)
      })

      rememberLeaving(get(), tab.id, pluginId, locationId)
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          ...view,
          showHidden: showHiddenFiles(),
          pluginId,
          locationId,
          locationDisplay: result.location,
          selectedEntryIds: new Set(),
          calculatingFolderIds: new Set(),
          isLoading: false,
          error: null,
          renamingEntryId: null,
          filter: '',
          unfilteredEntries: null,
          ...(opts?.recordHistory === false ? {} : pushHistory(t, { pluginId, locationId }))
        }))
      })

      window.api.store.set(`panel-${panelId}-state`, { pluginId, locationId: locationId || '' })
    } catch (err) {
      if (!isLatest()) return
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          isLoading: false,
          error: null
        }))
      })
      if (!opts?.silent) showToast(friendlyError(err), { variant: 'error', duration: 8000 })
    }
  },

  refreshAllPanels: async () => {
    await Promise.all([get().refresh('left'), get().refresh('right')])
  },

  refresh: async (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    try {
      const result = await window.api.plugins.readDirectory(tab.pluginId, tab.locationId)
      // Judge the cursor by the tab as it is NOW: while the listing was read
      // the user (or a caller like Ctrl+L with a file path) may have moved it,
      // and a reread must not throw it back. If the tab went somewhere else
      // meanwhile, this listing is stale: drop it.
      const now = [...get().left.tabs, ...get().right.tabs].find((t) => t.id === tab.id)
      if (!now || now.pluginId !== tab.pluginId || now.locationId !== tab.locationId) return
      const nowIndex = now.cursorIndex - parentOffset(now)
      const cursorName =
        nowIndex >= 0 && nowIndex < now.entries.length ? now.entries[nowIndex].name : null
      const currentTab = now

      const view = buildDirView(result, {
        showHidden: showHiddenFiles(),
        sortConfig: currentTab.sortConfig,
        hasParentRow: tab.locationId !== null,
        findCursor: cursorName ? (entries) => findEntryIndexByName(entries, cursorName) : undefined,
        // If the entry is gone, keep the cursor where it was (clamped).
        fallbackCursor: now.cursorIndex
      })

      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => {
          // Folder sizes computed with Space outlive the reread: a fresh
          // listing knows no folder sizes, so keep ours for folders still there.
          const knownSizes = new Map<string, number>()
          for (const e of t.unfilteredEntries ?? t.entries) {
            if (e.isContainer && e.size > 0) knownSizes.set(e.id, e.size)
          }
          const fresh = view.entries.map((e) => {
            const known = e.isContainer && !(e.size > 0) ? knownSizes.get(e.id) : undefined
            return known !== undefined ? { ...e, size: known } : e
          })
          // A selection can only hold entries that are still listed — a ghost
          // id would show "2 selected" with nothing marked and later feed F8.
          const listed = new Set(fresh.map((e) => e.id))
          const selectedEntryIds = new Set([...t.selectedEntryIds].filter((id) => listed.has(id)))
          const calculatingFolderIds = new Set(
            [...t.calculatingFolderIds].filter((id) => listed.has(id))
          )
          if (!t.filter) {
            return {
              ...t,
              ...view,
              entries: fresh,
              selectedEntryIds,
              calculatingFolderIds,
              showHidden: showHiddenFiles(),
              isLoading: false,
              error: null
            }
          }
          // A quick filter survives the reread: re-apply it to the fresh listing.
          const offset = parentOffset(t)
          const entries = fresh.filter((e) => matchesFilter(e, t.filter))
          const kept = cursorName ? findEntryIndexByName(entries, cursorName) : -1
          const maxIdx = Math.max(0, entries.length - 1 + offset)
          return {
            ...t,
            ...view,
            entries,
            unfilteredEntries: fresh,
            selectedEntryIds,
            calculatingFolderIds,
            cursorIndex: kept >= 0 ? kept + offset : Math.min(t.cursorIndex, maxIdx),
            showHidden: showHiddenFiles(),
            isLoading: false,
            error: null
          }
        })
      })
    } catch {
      // The folder itself is gone (deleted, unmounted): fall back to the
      // nearest folder that still exists instead of showing a dead listing.
      if (tab.pluginId !== DEFAULT_PLUGIN || tab.locationId === null) return
      const dir = await nearestExistingLocalDir(tab.locationId)
      if (!dir || dir === tab.locationId) return
      const now = getActiveTab(get()[panelId])
      if (now.id === tab.id && now.locationId === tab.locationId) await get().navigate(panelId, dir)
    }
  },

  setSort: (panelId, config) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const entries = sortEntries(tab.entries, config)
    const unfilteredEntries = tab.unfilteredEntries && sortEntries(tab.unfilteredEntries, config)
    // The cursor stays on the same file, wherever the new order puts it —
    // not on whatever lands at the old row number.
    const offset = parentOffset(tab)
    const cursorId = tab.entries[tab.cursorIndex - offset]?.id
    const moved = cursorId ? entries.findIndex((e) => e.id === cursorId) : -1
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        sortConfig: config,
        entries,
        unfilteredEntries,
        cursorIndex: moved >= 0 ? moved + offset : t.cursorIndex
      }))
    })
  },

  goBack: async (panelId) => stepHistory(get, set, panelId, -1),
  goForward: async (panelId) => stepHistory(get, set, panelId, 1),

  setFilter: (panelId, filter) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const all = tab.unfilteredEntries ?? tab.entries
    const offset = parentOffset(tab)
    const cursorId = tab.entries[tab.cursorIndex - offset]?.id
    const entries = filter ? all.filter((e) => matchesFilter(e, filter)) : all
    // Keep the cursor on the same file when it survives the filter; otherwise
    // land on the first match (not on "..").
    const kept = cursorId ? entries.findIndex((e) => e.id === cursorId) : -1
    let cursorIndex = kept >= 0 ? kept + offset : entries.length > 0 ? offset : 0
    if (tab.locationId === null && kept < 0) {
      // Home page: the cursor may sit on a bookmark row (listed after the
      // drives). Follow that bookmark through the filter when it survives.
      const before = homeBookmarks(tab)[tab.cursorIndex - tab.entries.length]
      const after = before ? homeBookmarks({ locationId: null, filter }).indexOf(before) : -1
      cursorIndex = after >= 0 ? entries.length + after : 0
    }
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        filter,
        entries,
        unfilteredEntries: filter ? all : null,
        cursorIndex
      }))
    })
  },

  swapPanels: () => {
    const { left, right } = get()
    set({ left: right, right: left })
    for (const id of ['left', 'right'] as const) {
      const t = getActiveTab(get()[id])
      window.api.store.set(`panel-${id}-state`, { pluginId: t.pluginId, locationId: t.locationId || '' })
    }
  },

  nextTab: (panelId, step) => {
    const panel = get()[panelId]
    const n = panel.tabs.length
    if (n < 2) return
    const i = panel.tabs.findIndex((t) => t.id === panel.activeTabId)
    set({ [panelId]: { ...panel, activeTabId: panel.tabs[(i + step + n) % n].id } })
  },

  toggleHidden: (_panelId) => {
    const next = !useSettingsStore.getState().showHiddenFiles
    useSettingsStore.getState().updateSettings({ showHiddenFiles: next })
    get().refreshAllPanels()
  },

  setCursor: (panelId, index) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const clamped = Math.max(0, Math.min(index, maxCursorIndex(tab)))
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, cursorIndex: clamped })) })
  },

  setCursorToName: (panelId, name) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const idx = findEntryIndexByName(tab.entries, name)
    if (idx < 0) return
    const cursorIndex = idx + parentOffset(tab)
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, cursorIndex })) })
  },

  startInlineRename: (panelId, entryId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, renamingEntryId: entryId })) })
  },

  clearInlineRename: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, renamingEntryId: null })) })
  },

  toggleSelect: (panelId, entryId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const newSet = new Set(tab.selectedEntryIds)
    if (newSet.has(entryId)) {
      newSet.delete(entryId)
    } else {
      newSet.add(entryId)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  spaceSelect: (panelId, entryIndex) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    if (entryIndex < 0 || entryIndex >= tab.entries.length) return
    const entry = tab.entries[entryIndex]

    const newSet = new Set(tab.selectedEntryIds)
    const wasSelected = newSet.has(entry.id)
    if (wasSelected) {
      newSet.delete(entry.id)
    } else {
      newSet.add(entry.id)
    }

    // Don't advance cursor on Space
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        selectedEntryIds: newSet
      }))
    })

    // Calculate folder size when selecting a container
    if (!wasSelected && entry.isContainer) {
      // Mark as calculating
      const calcSet = new Set(get()[panelId] ? getActiveTab(get()[panelId]).calculatingFolderIds : [])
      calcSet.add(entry.id)
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          calculatingFolderIds: new Set(calcSet)
        }))
      })

      window.api.util.calcFolderSize(entry.id).then((size) => {
        // Only update if still calculating (not cancelled)
        const currentTab = getActiveTab(get()[panelId])
        if (currentTab.calculatingFolderIds.has(entry.id)) {
          const newCalc = new Set(currentTab.calculatingFolderIds)
          newCalc.delete(entry.id)
          set({
            [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
              ...t,
              entries: t.entries.map((e) => (e.id === entry.id ? { ...e, size } : e)),
              unfilteredEntries:
                t.unfilteredEntries &&
                t.unfilteredEntries.map((e) => (e.id === entry.id ? { ...e, size } : e)),
              calculatingFolderIds: newCalc
            }))
          })
        }
      })
    }
  },

  updateEntrySize: (panelId, entryId, size) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        entries: t.entries.map((e) => (e.id === entryId ? { ...e, size } : e)),
        unfilteredEntries:
          t.unfilteredEntries &&
          t.unfilteredEntries.map((e) => (e.id === entryId ? { ...e, size } : e))
      }))
    })
  },

  cancelFolderCalculations: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        calculatingFolderIds: new Set()
      }))
    })
  },

  selectRange: (panelId, from, to) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const newSet = new Set(tab.selectedEntryIds)
    const start = Math.min(from, to)
    const end = Math.max(from, to)
    for (let i = start; i <= end; i++) {
      if (tab.entries[i]) newSet.add(tab.entries[i].id)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  selectAll: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const newSet = new Set(tab.entries.map((e) => e.id))
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  deselectAll: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: new Set() }))
    })
  },

  clearSelection: (panelId) => get().deselectAll(panelId),

  invertSelection: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    // Total Commander: Num * inverts the FILES. Folders keep whatever
    // selection they had — inverting must not drag every folder (and with it
    // whole trees) into the next F5 / F8.
    const newSet = new Set<string>()
    for (const entry of tab.entries) {
      const selected = tab.selectedEntryIds.has(entry.id)
      if (entry.isContainer ? selected : !selected) newSet.add(entry.id)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  selectGroup: (panelId, pattern) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const regex = globToRegex(pattern)
    const newSet = new Set(tab.selectedEntryIds)
    for (const entry of tab.entries) {
      if (regex.test(entry.name)) newSet.add(entry.id)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  unselectGroup: (panelId, pattern) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const regex = globToRegex(pattern)
    const newSet = new Set(tab.selectedEntryIds)
    for (const entry of tab.entries) {
      if (regex.test(entry.name)) newSet.delete(entry.id)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  },

  selectSameExt: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const offset = hasParentEntry(tab) ? 1 : 0
    const idx = tab.cursorIndex - offset
    if (idx < 0 || idx >= tab.entries.length) return
    const cursorEntry = tab.entries[idx]
    const ext = getExtension(cursorEntry.name)
    const newSet = new Set(tab.selectedEntryIds)
    for (const entry of tab.entries) {
      if (getExtension(entry.name) === ext) newSet.add(entry.id)
    }
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, selectedEntryIds: newSet })) })
  }
}))
