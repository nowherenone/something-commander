/**
 * Total Commander-style panel commands that need nothing but the stores.
 * Registered in App.tsx; bound in keybindings-store.
 */
import { useAppStore, type PanelId } from '../stores/app-store'
import { usePanelStore, parentOffset, homeBookmarks } from '../stores/panel-store'
import { nextSortConfig, type SortField } from '../utils/sort'

const active = (): PanelId => useAppStore.getState().activePanel
const other = (id: PanelId): PanelId => (id === 'left' ? 'right' : 'left')
const panels = (): ReturnType<typeof usePanelStore.getState> => usePanelStore.getState()

/** Event the panel's QuickFilterBar listens for (it owns the input). */
export const QUICK_FILTER_EVENT = 'commander:quick-filter'

export function openQuickFilter(seed?: string): void {
  window.dispatchEvent(new CustomEvent(QUICK_FILTER_EVENT, { detail: { panelId: active(), seed } }))
}

/** Root of a local path: `/` or the drive root. Null for anything else. */
export function localRootOf(locationId: string): string | null {
  const drive = /^[a-zA-Z]:/.exec(locationId)
  if (drive) return `${drive[0]}\\`
  return locationId.startsWith('/') ? '/' : null
}

/**
 * Ctrl+Left / Ctrl+Right. Pointing at the *other* panel opens the folder under
 * the cursor there (or the current folder when the cursor is on a file).
 * Pointing at the active panel itself brings the other panel's folder here.
 */
export function openInPanel(target: PanelId): void {
  const from = active()
  const fromTab = panels().getActiveTab(from)
  if (target !== from) {
    const idx = fromTab.cursorIndex - parentOffset(fromTab)
    const entry = fromTab.entries[idx]
    // Home page: the rows after the drives are bookmarks — open the folder
    // the bookmark points at, not the Filesystems page itself.
    const bookmark = entry ? undefined : homeBookmarks(fromTab)[idx - fromTab.entries.length]
    if (bookmark) {
      void panels().navigateWithPlugin(target, bookmark.pluginId || 'local-filesystem', bookmark.path)
      return
    }
    const locationId = entry?.isContainer ? entry.id : fromTab.locationId
    void panels().navigateWithPlugin(target, fromTab.pluginId, locationId)
  } else {
    const src = panels().getActiveTab(other(from))
    void panels().navigateWithPlugin(from, src.pluginId, src.locationId)
  }
}

function sortBy(field: SortField): void {
  const id = active()
  panels().setSort(id, nextSortConfig(panels().getActiveTab(id).sortConfig, field))
}

export const panelCommands = {
  historyBack: () => void panels().goBack(active()),
  historyForward: () => void panels().goForward(active()),
  swapPanels: () => panels().swapPanels(),
  /** Target = source: the other panel shows what this one shows. */
  matchPanels: () => {
    const tab = panels().getActiveTab(active())
    void panels().navigateWithPlugin(other(active()), tab.pluginId, tab.locationId)
  },
  openInLeft: () => openInPanel('left'),
  openInRight: () => openInPanel('right'),
  goRoot: () => {
    const tab = panels().getActiveTab(active())
    if (tab.pluginId !== 'local-filesystem' || !tab.locationId) return
    const root = localRootOf(tab.locationId)
    if (root && root !== tab.locationId) void panels().navigate(active(), root)
  },
  nextTab: () => panels().nextTab(active(), 1),
  prevTab: () => panels().nextTab(active(), -1),
  sortByName: () => sortBy('name'),
  sortByExt: () => sortBy('extension'),
  sortByDate: () => sortBy('modifiedAt'),
  sortBySize: () => sortBy('size'),
  quickFilter: () => openQuickFilter()
} as const
