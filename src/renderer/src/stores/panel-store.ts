import { create } from 'zustand'
import type { Entry, ColumnDefinition } from '@shared/types'
import { type SortConfig, sortEntries } from '../utils/sort'
import { isArchivePath, parseArchivePath } from '../utils/archive-path'
import { hasArchiveExtension } from '@shared/location-id'
import { getExtension } from '../utils/entry-helpers'
import { buildDirView, findEntryIndexById, findEntryIndexByName } from './panel-store-helpers'
import { showToast } from '../components/layout/Toast'
import { useSettingsStore } from './settings-store'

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
    /** `recordHistory: false` when replaying history (Alt+Left / Alt+Right). */
    opts?: { recordHistory?: boolean }
  ) => Promise<void>
  refresh: (panelId: 'left' | 'right') => Promise<void>
  refreshAllPanels: () => Promise<void>
  setSort: (panelId: 'left' | 'right', config: SortConfig) => void
  toggleHidden: (panelId: 'left' | 'right') => void
  setCursor: (panelId: 'left' | 'right', index: number) => void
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
        findCursor: previousLocationId
          ? (entries) => findEntryIndexById(entries, previousLocationId)
          : undefined
      })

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
      const errorSet = new Set(getActiveTab(get()[panelId]).errorFolderIds)
      if (locationId) errorSet.add(locationId)
      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => ({
          ...t,
          isLoading: false,
          error: null,
          errorFolderIds: errorSet
        }))
      })
      showToast(err instanceof Error ? err.message : String(err), { variant: 'error', duration: 8000 })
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
      const searchId = previousLocationId && isArchivePath(previousLocationId)
        ? parseArchivePath(previousLocationId).archive
        : previousLocationId

      const view = buildDirView(result, {
        showHidden: showHiddenFiles(),
        sortConfig: currentTab.sortConfig,
        hasParentRow: locationId !== null,
        findCursor: searchId ? (entries) => findEntryIndexById(entries, searchId) : undefined
      })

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
      showToast(err instanceof Error ? err.message : String(err), { variant: 'error', duration: 8000 })
    }
  },

  refreshAllPanels: async () => {
    await Promise.all([get().refresh('left'), get().refresh('right')])
  },

  refresh: async (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const oldEntryIndex = tab.cursorIndex - parentOffset(tab)
    const oldEntryName = oldEntryIndex >= 0 && oldEntryIndex < tab.entries.length
      ? tab.entries[oldEntryIndex].name
      : null

    try {
      const result = await window.api.plugins.readDirectory(tab.pluginId, tab.locationId)
      const currentTab = getActiveTab(get()[panelId])

      const view = buildDirView(result, {
        showHidden: showHiddenFiles(),
        sortConfig: currentTab.sortConfig,
        hasParentRow: tab.locationId !== null,
        findCursor: oldEntryName ? (entries) => findEntryIndexByName(entries, oldEntryName) : undefined,
        // If the entry is gone, keep the cursor where it was (clamped).
        fallbackCursor: tab.cursorIndex
      })

      set({
        [panelOfTab(get(), tab.id, panelId)]: updateTab(get()[panelOfTab(get(), tab.id, panelId)], tab.id, (t) => {
          if (!t.filter) {
            return { ...t, ...view, showHidden: showHiddenFiles(), isLoading: false, error: null }
          }
          // A quick filter survives the reread: re-apply it to the fresh listing.
          const offset = parentOffset(t)
          const entries = view.entries.filter((e) => matchesFilter(e, t.filter))
          const kept = oldEntryName ? findEntryIndexByName(entries, oldEntryName) : -1
          const maxIdx = Math.max(0, entries.length - 1 + offset)
          return {
            ...t,
            ...view,
            entries,
            unfilteredEntries: view.entries,
            cursorIndex: kept >= 0 ? kept + offset : Math.min(t.cursorIndex, maxIdx),
            showHidden: showHiddenFiles(),
            isLoading: false,
            error: null
          }
        })
      })
    } catch {
      // Silently fail on refresh errors
    }
  },

  setSort: (panelId, config) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const entries = sortEntries(tab.entries, config)
    const unfilteredEntries = tab.unfilteredEntries && sortEntries(tab.unfilteredEntries, config)
    set({
      [panelId]: updateTab(panel, tab.id, (t) => ({
        ...t,
        sortConfig: config,
        entries,
        unfilteredEntries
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
    const cursorIndex = kept >= 0 ? kept + offset : entries.length > 0 ? offset : 0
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
    const maxIdx = tab.entries.length - 1 + parentOffset(tab)
    const clamped = Math.max(0, Math.min(index, maxIdx))
    set({ [panelId]: updateTab(panel, tab.id, (t) => ({ ...t, cursorIndex: clamped })) })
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

  invertSelection: (panelId) => {
    const panel = get()[panelId]
    const tab = getActiveTab(panel)
    const newSet = new Set<string>()
    for (const entry of tab.entries) {
      if (!tab.selectedEntryIds.has(entry.id)) {
        newSet.add(entry.id)
      }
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
