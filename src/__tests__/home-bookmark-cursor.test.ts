import { describe, it, expect, beforeEach } from 'vitest'
import { usePanelStore, maxCursorIndex } from '../renderer/src/stores/panel-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'

const drive = (name: string) => ({
  id: `/${name}`,
  name,
  isContainer: true,
  size: -1,
  modifiedAt: 0,
  mimeType: 'inode/directory',
  iconHint: 'drive',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

function setTab(patch: Record<string, unknown>): void {
  const s = usePanelStore.getState()
  const panel = s.left
  usePanelStore.setState({
    left: {
      ...panel,
      tabs: panel.tabs.map((t) => (t.id === panel.activeTabId ? { ...t, ...patch } : t))
    }
  })
}

describe('cursor on home-page bookmarks', () => {
  beforeEach(() => {
    useBookmarksStore.setState({
      bookmarks: [
        { id: 'b1', name: 'Work', path: '/home/u/work', pluginId: 'local-filesystem' },
        { id: 'b2', name: 'Docs', path: '/home/u/docs', pluginId: 'local-filesystem' }
      ]
    })
  })

  it('reaches the bookmark rows listed after the drives', () => {
    setTab({ locationId: null, entries: [drive('a'), drive('b')], cursorIndex: 0 })
    const store = usePanelStore.getState()
    store.setCursor('left', 3)
    expect(usePanelStore.getState().getActiveTab('left').cursorIndex).toBe(3)
    store.setCursor('left', 99)
    expect(usePanelStore.getState().getActiveTab('left').cursorIndex).toBe(3)
    expect(maxCursorIndex(usePanelStore.getState().getActiveTab('left'))).toBe(3)
  })

  it('does not extend the cursor range inside a folder', () => {
    setTab({ locationId: '/home/u', entries: [drive('a'), drive('b')], cursorIndex: 0 })
    usePanelStore.getState().setCursor('left', 99)
    // ".." + two entries
    expect(usePanelStore.getState().getActiveTab('left').cursorIndex).toBe(2)
  })
})
