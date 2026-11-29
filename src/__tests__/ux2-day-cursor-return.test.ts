/**
 * UX day-2 walkthrough — where the cursor lands after going back / up:
 *  - Alt+Left landed on ".." instead of the row you had left (folders and
 *    archives); Alt+Right did restore it.
 *  - A breadcrumb click several levels up landed on ".." instead of the child
 *    you came from; so did leaving an archive for a folder above its own.
 *  - Backspace from "/" to the Filesystems page landed on the last bookmark,
 *    not on "/ (root)".
 *  - Ctrl+L with a file path landed on "..": a concurrent reread (folder
 *    watcher) threw the cursor back to where it was before the reread began.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { usePanelStore, resetCursorMemory } from '../renderer/src/stores/panel-store'
import { findReturnCursor, isSelfOrAncestorLocation } from '../renderer/src/stores/panel-store-helpers'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { dir, file, resetPanel, tabOf, cursorName } from './helpers/ux-nav'
import type { Entry } from '../shared/types'

const DISK: Record<string, Entry[]> = {
  '/': [dir('/w')],
  '/w': [dir('/w/a'), dir('/w/b'), file('/w/p.zip')],
  '/w/a': [dir('/w/a/deep'), file('/w/a/f.txt')],
  '/w/a/deep': [dir('/w/a/deep/deeper'), file('/w/a/deep/x')],
  '/w/a/deep/deeper': [file('/w/a/deep/deeper/leaf')],
  '/w/b': [file('/w/b/one'), file('/w/b/two')]
}
const ARCHIVE: Record<string, Entry[]> = {
  '/w/p.zip::': [dir('/w/p.zip::sub/', { name: 'sub' }), file('/w/p.zip::r.txt', { name: 'r.txt' })],
  '/w/p.zip::sub/': [file('/w/p.zip::sub/in.txt', { name: 'in.txt' })]
}

const api = window.api as unknown as { plugins: { readDirectory: ReturnType<typeof vi.fn> } }

beforeEach(() => {
  resetPanel('left')
  resetCursorMemory()
  useBookmarksStore.setState({ bookmarks: [{ id: 'b1', name: 'Work', path: '/w', pluginId: 'local-filesystem' }] })
  api.plugins.readDirectory.mockImplementation(async (pluginId: string, loc: string | null) => {
    if (loc === null) {
      return {
        entries: [dir('/', { name: '/ (root)', iconHint: 'drive' }), dir('/home/u', { name: '~ (u)', iconHint: 'drive' })],
        location: 'Filesystems',
        parentId: null,
        extraColumns: []
      }
    }
    const listing = pluginId === 'archive' ? ARCHIVE[loc] : DISK[loc]
    if (!listing) throw new Error(`ENOENT ${loc}`)
    return { entries: listing, location: loc, parentId: null, extraColumns: [] }
  })
})

const store = (): ReturnType<typeof usePanelStore.getState> => usePanelStore.getState()

describe('findReturnCursor', () => {
  const rows = [dir('/w/a'), dir('/w/b'), file('/w/p.zip')]
  it('finds the folder itself, then the child leading back to it', () => {
    expect(findReturnCursor(rows, '/w/b')).toBe(1)
    expect(findReturnCursor(rows, '/w/a/deep/deeper')).toBe(0)
    expect(findReturnCursor(rows, '/w/p.zip::sub/')).toBe(2)
    expect(findReturnCursor(rows, '/w/ab')).toBe(-1) // a sibling with a longer name is not a child
  })
  it('falls back to the remembered row name', () => {
    expect(findReturnCursor(rows, '/elsewhere', 'b')).toBe(1)
    expect(findReturnCursor(rows, null, null)).toBe(-1)
  })
  it('prefers the most specific ancestor', () => {
    const home = [dir('/', { name: '/ (root)' }), dir('/home/u', { name: '~' })]
    expect(findReturnCursor(home, '/home/u/docs')).toBe(1)
    expect(findReturnCursor(home, '/tmp/x')).toBe(0)
  })
  it('knows every id grammar', () => {
    expect(isSelfOrAncestorLocation('C:\\w', 'C:\\w\\x')).toBe(true)
    expect(isSelfOrAncestorLocation('/w/p.zip::', '/w/p.zip::sub/')).toBe(true)
    expect(isSelfOrAncestorLocation('/w/p.zip::sub/', '/w/p.zip::sub/deep/')).toBe(true)
    expect(isSelfOrAncestorLocation('/w/p', '/w/p.zip::')).toBe(false)
  })
})

describe('cursor after going up / back', () => {
  it('a breadcrumb jump several levels up lands on the child you came from', async () => {
    await store().navigate('left', '/w/a/deep/deeper')
    await store().navigate('left', '/w')
    expect(cursorName('left')).toBe('a')
  })

  it('Alt+Left returns to the row you had left, Alt+Right too', async () => {
    await store().navigate('left', '/w/a/deep')
    store().setCursorToName('left', 'x')
    await store().navigate('left', '/w/a') // Backspace: cursor on "deep"
    expect(cursorName('left')).toBe('deep')
    store().setCursorToName('left', 'f.txt')
    await store().navigate('left', '/w/b')
    await store().goBack('left') // back to /w/a: we left it on f.txt
    expect(tabOf('left').locationId).toBe('/w/a')
    expect(cursorName('left')).toBe('f.txt')
    await store().goBack('left') // back to /w/a/deep: we left it on x
    expect(cursorName('left')).toBe('x')
    await store().goForward('left') // /w/a again: we came from its child "deep"
    expect(cursorName('left')).toBe('deep')
  })

  it('Alt+Left inside an archive restores the row too', async () => {
    await store().navigateWithPlugin('left', 'archive', '/w/p.zip::')
    store().setCursorToName('left', 'r.txt')
    await store().navigateWithPlugin('left', 'local-filesystem', '/w/b')
    await store().goBack('left')
    expect(tabOf('left').locationId).toBe('/w/p.zip::')
    expect(cursorName('left')).toBe('r.txt')
  })

  it('leaving an archive for a folder above its own lands on the path back', async () => {
    await store().navigateWithPlugin('left', 'archive', '/w/p.zip::sub/')
    await store().navigateWithPlugin('left', 'local-filesystem', '/')
    expect(cursorName('left')).toBe('w')
  })

  it('Backspace from "/" lands on "/ (root)" on the Filesystems page', async () => {
    await store().navigate('left', '/')
    await store().navigate('left', null)
    expect(tabOf('left').locationId).toBeNull()
    expect(cursorName('left')).toBe('/ (root)')
  })
})

describe('a reread never undoes a cursor move made while it ran', () => {
  it('keeps a cursor set during the read (Ctrl+L with a file path)', async () => {
    await store().navigate('left', '/w/b')
    let release: () => void = () => {}
    api.plugins.readDirectory.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r({ entries: DISK['/w/b'], location: '/w/b', parentId: null, extraColumns: [] })
        })
    )
    const reread = store().refresh('left')
    store().setCursorToName('left', 'two')
    release()
    await reread
    expect(cursorName('left')).toBe('two')
  })

  it('drops a listing that arrives after the tab went elsewhere', async () => {
    await store().navigate('left', '/w/b')
    let release: () => void = () => {}
    api.plugins.readDirectory.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r({ entries: DISK['/w/b'], location: '/w/b', parentId: null, extraColumns: [] })
        })
    )
    const reread = store().refresh('left')
    await store().navigate('left', '/w/a')
    release()
    await reread
    expect(tabOf('left').locationId).toBe('/w/a')
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['deep', 'f.txt'])
  })
})
