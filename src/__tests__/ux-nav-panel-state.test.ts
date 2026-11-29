/**
 * Panel state the screen is drawn from (UX report: ghost selections, sizes
 * lost on refresh, cursor jumping on re-sort, home-page filter, bookmarks).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { usePanelStore, homeBookmarks, maxCursorIndex } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore, loadBookmarks } from '../renderer/src/stores/bookmarks-store'
import { openInPanel } from '../renderer/src/commands/panel-commands'
import { statusCounts } from '../renderer/src/components/panels/StatusBar'
import { dir, file, setTab, resetPanel, tabOf, selectedNames, cursorName } from './helpers/ux-nav'

const api = window.api as unknown as {
  plugins: { readDirectory: ReturnType<typeof vi.fn>; exists: ReturnType<typeof vi.fn> }
  store: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> }
}

const listing = (entries: ReturnType<typeof file>[], location = '/w') => ({
  entries,
  location,
  parentId: '/',
  extraColumns: []
})

beforeEach(() => {
  vi.clearAllMocks()
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
})

describe('refresh keeps the screen honest', () => {
  it('drops selections of files that no longer exist', async () => {
    setTab('left', {
      locationId: '/w',
      entries: [file('/w/a.txt'), file('/w/b.txt'), file('/w/c.txt')],
      selectedEntryIds: new Set(['/w/a.txt', '/w/b.txt'])
    })
    // a.txt and b.txt were deleted behind our back.
    api.plugins.readDirectory.mockResolvedValue(listing([file('/w/c.txt'), file('/w/d.txt')]))
    await usePanelStore.getState().refresh('left')

    expect(selectedNames('left')).toEqual([])
    expect(tabOf('left').selectedEntryIds.size).toBe(0)
    const counts = statusCounts(tabOf('left').entries, tabOf('left').selectedEntryIds)
    expect(counts.selectedCount).toBe(0)
  })

  it('keeps selections of files that are still there', async () => {
    setTab('left', {
      locationId: '/w',
      entries: [file('/w/a.txt'), file('/w/b.txt')],
      selectedEntryIds: new Set(['/w/a.txt', '/w/b.txt'])
    })
    api.plugins.readDirectory.mockResolvedValue(listing([file('/w/b.txt'), file('/w/z.txt')]))
    await usePanelStore.getState().refresh('left')
    expect(selectedNames('left')).toEqual(['b.txt'])
  })

  it('a hidden file selected before hiding hidden files is no longer selected', async () => {
    const hidden = file('/w/.secret', { attributes: { readonly: false, hidden: true, symlink: false } })
    setTab('left', {
      locationId: '/w',
      entries: [hidden, file('/w/a.txt')],
      selectedEntryIds: new Set(['/w/.secret', '/w/a.txt'])
    })
    // showHiddenFiles is off by default: the reread lists only a.txt.
    api.plugins.readDirectory.mockResolvedValue(listing([hidden, file('/w/a.txt')]))
    await usePanelStore.getState().refresh('left')
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['a.txt'])
    expect([...tabOf('left').selectedEntryIds]).toEqual(['/w/a.txt'])
  })

  it('keeps a folder size computed with Space', async () => {
    setTab('left', {
      locationId: '/w',
      entries: [dir('/w/big', { size: 4096 }), dir('/w/other'), file('/w/a.txt')]
    })
    api.plugins.readDirectory.mockResolvedValue(
      listing([dir('/w/big'), dir('/w/other'), dir('/w/new'), file('/w/a.txt')])
    )
    await usePanelStore.getState().refresh('left')
    const sizes = Object.fromEntries(tabOf('left').entries.map((e) => [e.name, e.size]))
    expect(sizes.big).toBe(4096)
    expect(sizes.other).toBe(-1)
    expect(sizes.new).toBe(-1)
  })

  it('keeps both under an active quick filter', async () => {
    const all = [dir('/w/big', { size: 4096 }), file('/w/a.txt'), file('/w/b.txt')]
    setTab('left', {
      locationId: '/w',
      filter: 'b',
      entries: [all[0], all[2]],
      unfilteredEntries: all,
      selectedEntryIds: new Set(['/w/a.txt', '/w/b.txt'])
    })
    api.plugins.readDirectory.mockResolvedValue(listing([dir('/w/big'), file('/w/b.txt')]))
    await usePanelStore.getState().refresh('left')
    expect(tabOf('left').entries.find((e) => e.name === 'big')?.size).toBe(4096)
    expect([...tabOf('left').selectedEntryIds]).toEqual(['/w/b.txt'])
  })
})

describe('status bar counts what is on screen', () => {
  it('"N selected" ignores selected files the quick filter hides', () => {
    const visible = [file('/w/zeta.log', { size: 10 })]
    const counts = statusCounts(visible, new Set(['/w/a.txt', '/w/zeta.log']))
    expect(counts.selectedCount).toBe(1)
    expect(counts.selectedSize).toBe(10)
    expect(statusCounts(visible, new Set(['/w/a.txt'])).selectedCount).toBe(0)
  })

  it('counts the home page bookmarks as folders', () => {
    expect(statusCounts([dir('/')], new Set(), 2)).toMatchObject({ fileCount: 0, dirCount: 3 })
  })
})

describe('selection and cursor helpers for other features', () => {
  it('clearSelection empties the selection', () => {
    setTab('left', { locationId: '/w', entries: [file('/w/a')], selectedEntryIds: new Set(['/w/a']) })
    usePanelStore.getState().clearSelection('left')
    expect(tabOf('left').selectedEntryIds.size).toBe(0)
  })

  it('setCursorToName puts the cursor on that file, and ignores unknown names', () => {
    setTab('left', { locationId: '/w', entries: [file('/w/a'), file('/w/b'), file('/w/c')], cursorIndex: 0 })
    usePanelStore.getState().setCursorToName('left', 'c')
    expect(cursorName('left')).toBe('c')
    usePanelStore.getState().setCursorToName('left', 'nope')
    expect(cursorName('left')).toBe('c')
  })
})

describe('changing the sort order', () => {
  it('keeps the cursor on the same file', () => {
    const entries = [file('/w/a.txt'), file('/w/m.txt'), file('/w/zeta.log')]
    setTab('left', { locationId: '/w', entries, cursorIndex: 3 }) // ".." + 3rd file
    expect(cursorName('left')).toBe('zeta.log')
    usePanelStore.getState().setSort('left', { field: 'name', direction: 'desc' })
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['zeta.log', 'm.txt', 'a.txt'])
    expect(cursorName('left')).toBe('zeta.log')
  })

  it('leaves the cursor on ".." when it was there', () => {
    setTab('left', { locationId: '/w', entries: [file('/w/a'), file('/w/b')], cursorIndex: 0 })
    usePanelStore.getState().setSort('left', { field: 'name', direction: 'desc' })
    expect(cursorName('left')).toBe('..')
  })
})

describe('Filesystems page', () => {
  const bookmarks = [
    { id: 'b1', name: 'Alpha', path: '/w/alpha', pluginId: 'local-filesystem' },
    { id: 'b2', name: 'Long', path: '/w/long', pluginId: 'local-filesystem' },
    { id: 'b3', name: 'Gone', path: '/w/gone', pluginId: 'local-filesystem' }
  ]
  const drives = [dir('/', { name: '/ (root)', iconHint: 'drive' }), dir('/home/me', { name: '~ (me)', iconHint: 'drive' })]

  beforeEach(() => {
    useBookmarksStore.setState({ bookmarks })
    setTab('left', { locationId: null, entries: drives, cursorIndex: 0 })
  })

  it('the quick filter narrows the bookmark rows too', () => {
    usePanelStore.getState().setFilter('left', 'lo')
    const tab = tabOf('left')
    expect(tab.entries).toEqual([])
    expect(homeBookmarks(tab).map((b) => b.name)).toEqual(['Long'])
    expect(maxCursorIndex(tab)).toBe(0)
    usePanelStore.getState().setCursor('left', 5)
    expect(tabOf('left').cursorIndex).toBe(0)
  })

  it('the cursor follows a bookmark through the filter', () => {
    usePanelStore.getState().setCursor('left', 3) // "Long": 2 drives + 2nd bookmark
    usePanelStore.getState().setFilter('left', 'o')
    // Rows now: "/ (root)", then the bookmarks Long and Gone.
    const tab = tabOf('left')
    const rows = [...tab.entries.map((e) => e.name), ...homeBookmarks(tab).map((b) => b.name)]
    expect(rows[tab.cursorIndex]).toBe('Long')
  })

  it('Ctrl+Right on a bookmark opens the bookmarked folder in the other panel', async () => {
    api.plugins.readDirectory.mockResolvedValue(listing([], '/w/long'))
    usePanelStore.getState().setCursor('left', 3) // "Long"
    openInPanel('right')
    await vi.waitFor(() => expect(tabOf('right').locationId).toBe('/w/long'))
  })

  it('removing the last bookmark leaves a valid top cursor row', () => {
    usePanelStore.getState().setCursor('left', 4)
    useBookmarksStore.getState().removeBookmark('b3')
    expect(maxCursorIndex(tabOf('left'))).toBe(3)
  })
})

describe('bookmarks', () => {
  it('a folder can be bookmarked once', () => {
    const store = useBookmarksStore.getState()
    expect(store.addBookmark('Work', '/w', 'local-filesystem')).toBe(true)
    expect(store.addBookmark('Work again', '/w/', 'local-filesystem')).toBe(false)
    expect(useBookmarksStore.getState().bookmarks.map((b) => b.name)).toEqual(['Work'])
    expect(store.addBookmark('Nothing', '', 'local-filesystem')).toBe(false)
  })

  it('duplicates saved by an older version are dropped on load', async () => {
    api.store.get.mockResolvedValue([
      { id: '1', name: 'A', path: '/a', pluginId: 'local-filesystem' },
      { id: '2', name: 'A again', path: '/a', pluginId: 'local-filesystem' },
      { id: '3', name: 'B', path: '/b', pluginId: 'local-filesystem' }
    ])
    await loadBookmarks()
    expect(useBookmarksStore.getState().bookmarks.map((b) => b.name)).toEqual(['A', 'B'])
  })
})

describe('Quick View (Ctrl+Q)', () => {
  it('turns the OPPOSITE panel into the viewer and toggles off again', () => {
    useAppStore.getState().toggleQuickView()
    expect(useAppStore.getState()).toMatchObject({ leftViewMode: 'brief', rightViewMode: 'quickview' })
    useAppStore.getState().toggleQuickView()
    expect(useAppStore.getState()).toMatchObject({ leftViewMode: 'brief', rightViewMode: 'brief' })

    useAppStore.setState({ activePanel: 'right' })
    useAppStore.getState().toggleQuickView()
    expect(useAppStore.getState()).toMatchObject({ leftViewMode: 'quickview', rightViewMode: 'brief' })
  })

  it('the viewer panel never becomes the active panel', () => {
    useAppStore.getState().toggleQuickView() // right is the viewer
    useAppStore.getState().toggleActivePanel()
    expect(useAppStore.getState().activePanel).toBe('left')
    useAppStore.getState().setActivePanel('right')
    expect(useAppStore.getState().activePanel).toBe('left')
  })
})

describe('failed navigation', () => {
  it('stays put and does not paint a FILE red as a broken folder', async () => {
    setTab('left', { locationId: '/w', entries: [file('/w/a.txt')] })
    api.plugins.readDirectory.mockRejectedValue(
      new Error("Error invoking remote method 'plugin:readDirectory': Error: ENOTDIR: not a directory, scandir '/w/a.txt'")
    )
    await usePanelStore.getState().navigate('left', '/w/a.txt')
    expect(tabOf('left').locationId).toBe('/w')
    expect(tabOf('left').errorFolderIds.has('/w/a.txt')).toBe(false)
  })
})
