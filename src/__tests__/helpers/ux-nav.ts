import { usePanelStore, type TabState } from '../../renderer/src/stores/panel-store'
import type { Entry } from '../../shared/types/entry'

export const file = (path: string, patch: Partial<Entry> = {}): Entry => ({
  id: path,
  name: path.split('/').pop() || path,
  isContainer: false,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false },
  ...patch
})

export const dir = (path: string, patch: Partial<Entry> = {}): Entry =>
  file(path, { isContainer: true, size: -1, iconHint: 'folder', ...patch })

/** Patch the active tab of a panel directly (what a finished navigation would leave). */
export function setTab(panelId: 'left' | 'right', patch: Partial<TabState>): void {
  const panel = usePanelStore.getState()[panelId]
  usePanelStore.setState({
    [panelId]: {
      ...panel,
      tabs: panel.tabs.map((t) => (t.id === panel.activeTabId ? { ...t, ...patch } : t))
    }
  } as never)
}

/** Reduce a panel to one pristine-looking tab. */
export function resetPanel(panelId: 'left' | 'right'): void {
  const store = usePanelStore.getState()
  const panel = store[panelId]
  for (const t of panel.tabs.slice(1)) usePanelStore.getState().closeTab(panelId, t.id)
  usePanelStore.getState().switchTab(panelId, usePanelStore.getState()[panelId].tabs[0].id)
  setTab(panelId, {
    pluginId: 'local-filesystem',
    locationId: null,
    locationDisplay: '',
    entries: [],
    parentId: null,
    selectedEntryIds: new Set(),
    calculatingFolderIds: new Set(),
    errorFolderIds: new Set(),
    cursorIndex: 0,
    sortConfig: { field: 'name', direction: 'asc' },
    filter: '',
    unfilteredEntries: null,
    history: [],
    historyIndex: -1,
    isLoading: false
  })
}

export const tabOf = (panelId: 'left' | 'right'): TabState => usePanelStore.getState().getActiveTab(panelId)

/** Names the list shows as selected. */
export const selectedNames = (panelId: 'left' | 'right'): string[] => {
  const t = tabOf(panelId)
  return t.entries.filter((e) => t.selectedEntryIds.has(e.id)).map((e) => e.name)
}

/** Name under the cursor ('..' for the parent row, undefined past the entries). */
export const cursorName = (panelId: 'left' | 'right'): string | undefined => {
  const t = tabOf(panelId)
  const offset = t.locationId !== null ? 1 : 0
  if (offset && t.cursorIndex === 0) return '..'
  return t.entries[t.cursorIndex - offset]?.name
}
