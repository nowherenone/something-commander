/**
 * UX walkthrough regressions, search dialog (Alt+F7): keyboard-reachable
 * results, Esc stops a running search before it closes the dialog, the 500
 * cap is announced, the last search is remembered, archives are searched
 * through their listing, the Filesystems page says it cannot be searched.
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SearchDialog, resetSearchMemory } from '../renderer/src/components/dialogs/SearchDialog'
import {
  parentOfResult,
  searchArchiveListing,
  searchScopeFor,
  SEARCH_LIMIT
} from '../renderer/src/utils/search-scope'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { isModalOpen } from '../renderer/src/hooks/useKeyboard'

const util = (): Record<string, ReturnType<typeof vi.fn>> => window.api.util as never

function seed(pluginId: string, locationId: string | null, locationDisplay?: string): void {
  useAppStore.setState({ activePanel: 'left' })
  const s = usePanelStore.getState()
  const tab = s.getActiveTab('left')
  usePanelStore.setState({
    left: {
      ...s.left,
      tabs: s.left.tabs.map((t) =>
        t.id === tab.id ? { ...t, pluginId, locationId, locationDisplay: locationDisplay ?? locationId ?? 'Filesystems' } : t
      )
    }
  } as never)
}

const hit = (p: string, isDirectory = false) => ({ path: p, name: p.split('/').pop()!, isDirectory, size: isDirectory ? 0 : 21 })
const HITS = [hit('/r/alpha/beta/target.txt'), hit('/r/alpha/target.d', true), hit('/r/target-3.log')]

let onClose: ReturnType<typeof vi.fn>
let onNavigateTo: ReturnType<typeof vi.fn>
const open = () => render(<SearchDialog searchRoot="/r" onClose={onClose} onNavigateTo={onNavigateTo} />)
const nameInput = (): HTMLInputElement => screen.getByPlaceholderText('*.txt, report*, etc.') as HTMLInputElement
const list = (): HTMLElement => screen.getByRole('listbox')
const active = (): string | null => document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? null
const note = (): string => screen.getByRole('status').textContent || ''

async function runSearch(pattern = 'target*'): Promise<void> {
  fireEvent.change(nameInput(), { target: { value: pattern } })
  fireEvent.keyDown(nameInput(), { key: 'Enter' })
  await waitFor(() => expect(note()).not.toMatch(/Searching/))
}

beforeEach(() => {
  resetSearchMemory()
  document.body.innerHTML = ''
  useOverlayStore.setState({ overlays: [] })
  onClose = vi.fn()
  onNavigateTo = vi.fn()
  seed('local-filesystem', '/r')
  util().searchFiles.mockReset().mockResolvedValue(HITS)
  util().cancelSearch.mockReset().mockResolvedValue(true)
  util().enumerateFiles.mockReset().mockResolvedValue([])
  util().openViewerWindow.mockClear()
})

describe('search scope helpers', () => {
  it('local folder, archive, and places that cannot be searched', () => {
    expect(searchScopeFor({ pluginId: 'local-filesystem', locationId: '/r' })).toMatchObject({ kind: 'local', root: '/r' })
    expect(searchScopeFor({ pluginId: 'archive', locationId: '/t/x.zip::sub/', locationDisplay: '[x.zip]/sub' })).toEqual({
      kind: 'archive', root: '/t/x.zip::sub/', label: '[x.zip]/sub'
    })
    const home = searchScopeFor({ pluginId: 'local-filesystem', locationId: null, locationDisplay: 'Filesystems' })
    expect(home).toMatchObject({ kind: 'none' })
    expect(home.kind === 'none' && home.reason).toMatch(/Open a folder first/)
    expect(searchScopeFor({ pluginId: 'sftp', locationId: 'u@h:22::/srv' })).toMatchObject({ kind: 'none' })
  })

  it('searches an archive listing by name', () => {
    const listing = [
      { sourcePath: '/t/x.zip::sub/', relativePath: 'sub', size: 0, isDirectory: true },
      { sourcePath: '/t/x.zip::sub/s.txt', relativePath: 'sub/s.txt', size: 8, isDirectory: false },
      { sourcePath: '/t/x.zip::a.txt', relativePath: 'a.txt', size: 6, isDirectory: false },
      { sourcePath: '/t/x.zip::inner.zip', relativePath: 'inner.zip', size: 763, isDirectory: false }
    ]
    expect(searchArchiveListing(listing, '/t/x.zip::', '*.txt', 10).map((r) => r.path)).toEqual([
      '/t/x.zip::sub/s.txt', '/t/x.zip::a.txt'
    ])
    expect(searchArchiveListing(listing, '/t/x.zip::', 'sub', 10)).toEqual([
      { path: '/t/x.zip::sub/', name: 'sub', isDirectory: true, size: 0 }
    ])
    expect(searchArchiveListing(listing, '/t/x.zip::sub/', '*', 10).map((r) => r.name)).toEqual(['s.txt', 'a.txt', 'inner.zip'])
    expect(searchArchiveListing(listing, '/t/x.zip::', '*', 2)).toHaveLength(2)
  })

  it('finds the folder that lists a result', () => {
    expect(parentOfResult('/r/alpha/beta/target.txt', 'local')).toBe('/r/alpha/beta')
    expect(parentOfResult('/top.txt', 'local')).toBe('/')
    expect(parentOfResult('C:\\Users\\u\\a.txt', 'local')).toBe('C:\\Users\\u')
    expect(parentOfResult('C:\\a.txt', 'local')).toBe('C:\\')
    expect(parentOfResult('/t/x.zip::sub/deep/d.txt', 'archive')).toBe('/t/x.zip::sub/deep/')
    expect(parentOfResult('/t/x.zip::a.txt', 'archive')).toBe('/t/x.zip::')
    expect(parentOfResult('/t/x.zip::sub/', 'archive')).toBe('/t/x.zip::')
  })
})

describe('<SearchDialog>', () => {
  it('is a modal that owns the keyboard', () => {
    open()
    expect(isModalOpen()).toBe(true)
    expect(document.activeElement).toBe(nameInput())
  })

  it('results are reachable and usable by keyboard alone', async () => {
    open()
    await runSearch()
    expect(util().searchFiles).toHaveBeenCalledWith('/r', 'target*', '', SEARCH_LIMIT + 1, expect.any(String))
    expect(note()).toMatch(/3 results/)

    fireEvent.keyDown(nameInput(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(list())
    expect(active()).toContain('target.txt')
    fireEvent.keyDown(list(), { key: 'ArrowDown' })
    expect(active()).toContain('target.d')
    fireEvent.keyDown(list(), { key: 'End' })
    expect(active()).toContain('target-3.log')
    fireEvent.keyDown(list(), { key: 'F3' })
    expect(util().openViewerWindow).toHaveBeenCalledWith('local-filesystem', '/r/target-3.log', 'target-3.log')
    fireEvent.keyDown(list(), { key: 'Home' })
    fireEvent.keyDown(list(), { key: 'ArrowUp' }) // above the first row: back to the field
    expect(document.activeElement).toBe(nameInput())

    fireEvent.keyDown(nameInput(), { key: 'ArrowDown' })
    fireEvent.keyDown(list(), { key: 'Enter' })
    expect(onNavigateTo).toHaveBeenCalledWith('/r/alpha/beta', 'target.txt')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a click selects a row, a double-click goes to it', async () => {
    open()
    await runSearch()
    const row = screen.getByText('target-3.log').closest('tr')!
    fireEvent.click(row)
    expect(onNavigateTo).not.toHaveBeenCalled()
    expect(active()).toContain('target-3.log')
    fireEvent.doubleClick(row)
    expect(onNavigateTo).toHaveBeenCalledWith('/r', 'target-3.log')
  })

  it('says when only the first 500 matches are shown', async () => {
    util().searchFiles.mockResolvedValue(Array.from({ length: SEARCH_LIMIT + 1 }, (_, i) => hit(`/r/f${i}.dat`)))
    open()
    await runSearch('*')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(SEARCH_LIMIT)
    expect(note()).toMatch(/first 500 matches — there are more/)
  })

  it('Esc stops a running search and keeps the dialog; the next Esc closes it', async () => {
    let finish: (r: unknown) => void = () => {}
    util().searchFiles.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    open()
    fireEvent.change(nameInput(), { target: { value: '*' } })
    fireEvent.keyDown(nameInput(), { key: 'Enter' })
    await waitFor(() => expect(note()).toMatch(/Searching/))
    const id = util().searchFiles.mock.calls[0][4]

    fireEvent.keyDown(nameInput(), { key: 'Escape' })
    expect(util().cancelSearch).toHaveBeenCalledWith(id)
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => finish([HITS[0]]))
    await waitFor(() => expect(note()).toMatch(/Stopped — 1 result/))

    // Esc reaching the overlay stack (focus not in a field) closes it now.
    await waitFor(() => expect(useOverlayStore.getState().overlays).toHaveLength(1))
    act(() => useOverlayStore.getState().dismissTop())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Esc from the overlay stack during a search stops it instead of closing', async () => {
    util().searchFiles.mockImplementation(() => new Promise(() => {}))
    open()
    fireEvent.keyDown(nameInput(), { key: 'Enter' })
    await waitFor(() => expect(note()).toMatch(/Searching/))
    act(() => useOverlayStore.getState().dismissTop())
    expect(util().cancelSearch).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('remembers the last pattern and results when reopened on the same folder', async () => {
    const first = open()
    await runSearch('target*')
    first.unmount()
    open()
    expect(nameInput().value).toBe('target*')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3)

    // Another folder: the pattern is kept, the stale results are not.
    document.body.innerHTML = ''
    seed('local-filesystem', '/elsewhere')
    open()
    expect(nameInput().value).toBe('target*')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
  })

  it('inside an archive it searches the archive listing — content search is switched off', async () => {
    seed('archive', '/t/x.zip::', '[x.zip]')
    util().enumerateFiles.mockResolvedValue([
      { sourcePath: '/t/x.zip::sub/', relativePath: 'sub', size: 0, isDirectory: true },
      { sourcePath: '/t/x.zip::sub/s.txt', relativePath: 'sub/s.txt', size: 8, isDirectory: false },
      { sourcePath: '/t/x.zip::a.txt', relativePath: 'a.txt', size: 6, isDirectory: false }
    ])
    open()
    expect((screen.getByPlaceholderText(/Not available inside archives/) as HTMLInputElement).disabled).toBe(true)
    await runSearch('*.txt')
    expect(util().enumerateFiles).toHaveBeenCalledWith('archive', ['/t/x.zip::'], '')
    expect(util().searchFiles).not.toHaveBeenCalled()
    expect(note()).toMatch(/2 results/)
    fireEvent.keyDown(nameInput(), { key: 'ArrowDown' })
    fireEvent.keyDown(list(), { key: 'F3' })
    expect(util().openViewerWindow).toHaveBeenCalledWith('archive', '/t/x.zip::sub/s.txt', 's.txt')
    fireEvent.keyDown(list(), { key: 'Enter' })
    expect(onNavigateTo).toHaveBeenCalledWith('/t/x.zip::sub/', 's.txt')
  })

  it('on the Filesystems page it explains instead of answering "No files found"', () => {
    seed('local-filesystem', null, 'Filesystems')
    open()
    expect(screen.getByText(/Open a folder first/)).toBeTruthy()
    expect(nameInput().disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Search' }) as HTMLButtonElement).disabled).toBe(true)
    expect(util().searchFiles).not.toHaveBeenCalled()
  })

  it('a failed search is reported in plain words', async () => {
    util().searchFiles.mockRejectedValue(new Error("Error invoking remote method 'util:searchFiles': Error: EACCES: permission denied"))
    open()
    fireEvent.keyDown(nameInput(), { key: 'Enter' })
    const msg = await screen.findByText(/Search failed/)
    expect(msg.textContent).not.toMatch(/Error invoking remote method/)
  })
})
