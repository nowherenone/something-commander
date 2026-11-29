/**
 * The panel as the user drives it: typing in the address bar, the home page
 * cursor, and the attributes end-to-end tests read.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import React from 'react'
import { FilePanel } from '../renderer/src/components/panels/FilePanel'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { dir, file, resetPanel, tabOf, cursorName } from './helpers/ux-nav'

const api = window.api as unknown as {
  plugins: Record<'readDirectory' | 'resolveLocation' | 'statEntry' | 'exists', ReturnType<typeof vi.fn>>
  store: { get: ReturnType<typeof vi.fn> }
  util: { getHomeDir: ReturnType<typeof vi.fn> }
}

/** A tiny disk: /w/fx holds a folder and two files; /root is unreadable. */
const DISK: Record<string, ReturnType<typeof file>[]> = {
  '/w/fx': [dir('/w/fx/alpha'), file('/w/fx/a.txt'), file('/w/fx/zeta.log')],
  '/w/fx/alpha': [file('/w/fx/alpha/x.txt')],
  '/home/test': [dir('/home/test/docs')]
}
const FILES = new Set(['/w/fx/a.txt', '/w/fx/zeta.log', '/w/fx/alpha/x.txt'])

beforeEach(() => {
  vi.clearAllMocks()
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
  api.util.getHomeDir.mockResolvedValue('/home/test')
  api.plugins.exists.mockResolvedValue(true)
  api.plugins.readDirectory.mockImplementation(async (_p: string, loc: string | null) => {
    if (loc === null) {
      return { entries: [dir('/', { name: '/ (root)', iconHint: 'drive' })], location: 'Filesystems', parentId: null, extraColumns: [] }
    }
    if (loc === '/root') throw new Error("Error invoking remote method 'plugin:readDirectory': Error: EACCES: permission denied, scandir '/root'")
    if (FILES.has(loc)) throw new Error(`ENOTDIR: not a directory, scandir '${loc}'`)
    if (!DISK[loc]) throw new Error(`ENOENT: no such file or directory, scandir '${loc}'`)
    return { entries: DISK[loc], location: loc, parentId: loc.replace(/\/[^/]+$/, '') || '/', extraColumns: [] }
  })
  api.plugins.resolveLocation.mockImplementation(async (_p: string, input: string) =>
    DISK[input] || FILES.has(input) || input === '/root' ? input : null
  )
  api.plugins.statEntry.mockImplementation(async (_p: string, id: string) =>
    FILES.has(id) ? { size: 1, modifiedAt: 0, isDirectory: false } : { size: 0, modifiedAt: 0, isDirectory: true }
  )
  // Saved session: the left panel in /w/fx.
  api.store.get.mockImplementation(async (key: string) =>
    key === 'layout'
      ? {
          splitRatio: 0.5, leftViewMode: 'brief', rightViewMode: 'brief',
          panels: {
            left: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w/fx', cursorIndex: 1, sortField: 'name', sortDirection: 'asc' }] },
            right: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w/fx', cursorIndex: 0, sortField: 'name', sortDirection: 'asc' }] }
          }
        }
      : null
  )
})
afterEach(cleanup)

async function mountPanel(): Promise<void> {
  render(<FilePanel panelId="left" />)
  await vi.waitFor(() => expect(tabOf('left').locationId).toBe('/w/fx'))
}

async function typeAddress(text: string): Promise<void> {
  act(() => {
    window.dispatchEvent(new CustomEvent('commander:focus-address-bar', { detail: { panelId: 'left' } }))
  })
  const input = screen.getByLabelText('Path')
  fireEvent.change(input, { target: { value: text } })
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 20))
  })
}

describe('typing a path into the address bar', () => {
  it('a path that does not exist: the panel stays, the edit stays, a message shows', async () => {
    await mountPanel()
    expect(cursorName('left')).toBe('alpha')
    await typeAddress('/nonexistent/path')
    expect(tabOf('left').locationId).toBe('/w/fx') // not inside "alpha"
    expect(screen.getByRole('alert')).toHaveTextContent('Path not found: /nonexistent/path')
    expect((screen.getByLabelText('Path') as HTMLInputElement).value).toBe('/nonexistent/path')
  })

  it('a relative name opens that subfolder of the panel', async () => {
    await mountPanel()
    await typeAddress('alpha')
    expect(tabOf('left').locationId).toBe('/w/fx/alpha')
    expect(screen.queryByLabelText('Path')).toBeNull()
  })

  it('~ opens the home folder', async () => {
    await mountPanel()
    await typeAddress('~')
    expect(tabOf('left').locationId).toBe('/home/test')
  })

  it('a path to a FILE opens its folder with the cursor on the file, nothing turns red', async () => {
    await mountPanel()
    await typeAddress('alpha/x.txt')
    expect(tabOf('left').locationId).toBe('/w/fx/alpha')
    expect(cursorName('left')).toBe('x.txt')
    expect(tabOf('left').errorFolderIds.size).toBe(0)
  })

  it('a folder that may not be read says so in plain words and keeps the edit', async () => {
    await mountPanel()
    await typeAddress('/root')
    expect(tabOf('left').locationId).toBe('/w/fx')
    expect(screen.getByRole('alert')).toHaveTextContent('Permission denied: /root')
  })
})

describe('panel element', () => {
  it('exposes panel id, active flag, location and view mode', async () => {
    await mountPanel()
    const el = document.querySelector('[data-panel="left"]')!
    expect(el).toHaveAttribute('data-active', 'true')
    expect(el).toHaveAttribute('data-location', '/w/fx')
    expect(el).toHaveAttribute('data-view', 'brief')
    act(() => useAppStore.getState().setViewMode('left', 'info'))
    expect(el).toHaveAttribute('data-view', 'info')
  })
})

describe('Filesystems page', () => {
  it('removing the bookmark under the cursor moves the cursor to the last row', async () => {
    useBookmarksStore.setState({
      bookmarks: [
        { id: 'b1', name: 'Alpha', path: '/w/fx/alpha', pluginId: 'local-filesystem' },
        { id: 'b2', name: 'Beta', path: '/w/fx/beta', pluginId: 'local-filesystem' }
      ]
    })
    await mountPanel()
    await act(async () => {
      await usePanelStore.getState().navigate('left', null)
    })
    act(() => usePanelStore.getState().setCursor('left', 2)) // drive, Alpha, >Beta
    expect(tabOf('left').cursorIndex).toBe(2)
    act(() => useBookmarksStore.getState().removeBookmark('b2'))
    expect(tabOf('left').cursorIndex).toBe(1)
  })

  it('the quick filter hides bookmarks that do not match', async () => {
    useBookmarksStore.setState({
      bookmarks: [
        { id: 'b1', name: 'Alpha', path: '/w/fx/alpha', pluginId: 'local-filesystem' },
        { id: 'b2', name: 'Long', path: '/w/fx/long', pluginId: 'local-filesystem' }
      ]
    })
    await mountPanel()
    await act(async () => {
      await usePanelStore.getState().navigate('left', null)
    })
    act(() => usePanelStore.getState().setFilter('left', 'lo'))
    const rows = Array.from(document.querySelectorAll('[data-file-list="left"] [role="row"]')).map((r) => r.textContent)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('Long')
  })
})
