/**
 * UX walkthrough regressions, Compare Directories:
 *  - it was not a modal: keys went to the panels behind it (F8 opened a hidden
 *    Delete confirm) and Esc did not close it
 *  - folders were always "=" even when their contents differed
 *  - Sync started copying on one click, with no list of what it would copy
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, renderHook } from '@testing-library/react'
import { DirCompare, compareEntries, sameTree } from '../renderer/src/components/dialogs/DirCompare'
import { isModalOpen, useKeyboard } from '../renderer/src/hooks/useKeyboard'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { useCommandLineStore } from '../renderer/src/stores/command-line-store'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import type { Entry } from '../shared/types/entry'

const entry = (side: string, name: string, size: number, modifiedAt: number, isContainer = false): Entry => ({
  id: `/${side}/${name}`,
  name,
  isContainer,
  size: isContainer ? -1 : size,
  modifiedAt,
  mimeType: '',
  iconHint: isContainer ? 'folder' : 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

const NOW = 1_800_000_000_000
const LEFT = [
  entry('l', 'both', 0, NOW, true),
  entry('l', 'same-dir', 0, NOW, true),
  entry('l', 'onlyLdir', 0, NOW, true),
  entry('l', 'newL.txt', 19, NOW),
  entry('l', 'newR.txt', 4, NOW - 1e9),
  entry('l', 'onlyL.txt', 5, NOW),
  entry('l', 'same.txt', 5, NOW),
  entry('l', 'big.bin', 52_428_800, NOW)
]
const RIGHT = [
  entry('r', 'both', 0, NOW, true),
  entry('r', 'same-dir', 0, NOW, true),
  entry('r', 'newL.txt', 4, NOW - 1e9),
  entry('r', 'newR.txt', 20, NOW),
  entry('r', 'onlyR.txt', 6, NOW),
  entry('r', 'same.txt', 5, NOW),
  entry('r', 'big.bin', 52_428_800, NOW)
]

const util = (): Record<string, ReturnType<typeof vi.fn>> => window.api.util as never
const tree = (...files: Array<[string, number]>) =>
  files.map(([relativePath, size]) => ({ sourcePath: relativePath, destPath: relativePath, relativePath, size, isDirectory: size < 0 }))

let onClose: ReturnType<typeof vi.fn>
let toRight: ReturnType<typeof vi.fn>
let toLeft: ReturnType<typeof vi.fn>
const open = () =>
  render(
    <DirCompare
      leftPath="/very/long/path/to/the/left/folder"
      rightPath="/very/long/path/to/the/right/folder"
      leftEntries={LEFT}
      rightEntries={RIGHT}
      onClose={onClose}
      onSyncLeftToRight={toRight}
      onSyncRightToLeft={toLeft}
    />
  )
const statusOf = (name: string): string =>
  (screen.getByText(name, { exact: false, selector: 'td' }).closest('tr')!.children[1] as HTMLElement).textContent || ''
const rowText = (name: string): string =>
  screen.getByText(name, { exact: false, selector: 'td' }).closest('tr')!.textContent || ''

beforeEach(() => {
  document.body.innerHTML = ''
  useOverlayStore.setState({ overlays: [] })
  useCommandLineStore.setState({ text: '', summoned: false, focusRequest: 0, output: null, running: null })
  useAppStore.setState({ activePanel: 'left' })
  onClose = vi.fn()
  toRight = vi.fn()
  toLeft = vi.fn()
  util().enumerateFiles.mockReset().mockImplementation(async (_plugin: string, ids: string[]) => {
    const id = ids[0]
    if (id === '/l/both') return tree(['both', -1], ['both/a.txt', 2])
    if (id === '/r/both') return tree(['both', -1], ['both/a.txt', 10], ['both/extra.txt', 6])
    return tree(['same-dir', -1], ['same-dir/x.txt', 3], ['same-dir/sub', -1])
  })
})

describe('compareEntries / sameTree', () => {
  it('a folder on both sides is never "=" on trust', () => {
    const status = (folders = {}) =>
      Object.fromEntries(compareEntries(LEFT, RIGHT, folders).map((i) => [i.name, i.status]))
    expect(status()).toMatchObject({ both: 'checking', 'same-dir': 'checking', onlyLdir: 'only-left' })
    expect(status({ both: 'differs', 'same-dir': 'equal' })).toMatchObject({
      both: 'differs', 'same-dir': 'equal',
      'newL.txt': 'newer-left', 'newR.txt': 'newer-right',
      'onlyL.txt': 'only-left', 'onlyR.txt': 'only-right', 'same.txt': 'equal'
    })
  })
  it('a file on one side and a folder of the same name on the other differ', () => {
    const items = compareEntries([entry('l', 'x', 3, NOW)], [entry('r', 'x', 0, NOW, true)])
    expect(items[0].status).toBe('differs')
  })
  it('trees match only with the same paths and file sizes — an extra empty folder counts', () => {
    expect(sameTree(tree(['d', -1], ['d/a', 1]), tree(['d/a', 1], ['d', -1]))).toBe(true)
    expect(sameTree(tree(['d/a', 1]), tree(['d/a', 2]))).toBe(false)
    expect(sameTree(tree(['d/a', 1]), tree(['d/a', 1], ['d/b', 1]))).toBe(false)
    expect(sameTree(tree(['d/a', 1]), tree(['d/a', 1], ['d/empty', -1]))).toBe(false)
    expect(sameTree(tree(['d\\a', 1]), tree(['d/a', 1]))).toBe(true)
  })
})

describe('<DirCompare>', () => {
  it('is a real modal: registered, owns the keyboard, Esc closes it', async () => {
    usePanelStore.setState({ setCursor: vi.fn() } as never)
    renderHook(() => useKeyboard())
    open()
    expect(document.querySelector('[role="dialog"][aria-modal="true"]')).not.toBeNull()
    expect(isModalOpen()).toBe(true)
    expect(useOverlayStore.getState().overlays.map((o) => o.id)).toEqual(['dir-compare'])

    // Keys that used to reach the panel behind: cursor, selection, delete, typing.
    for (const key of ['ArrowDown', 'Insert', 'F8', 'Delete', 'x']) {
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
    }
    expect(usePanelStore.getState().setCursor).not.toHaveBeenCalled()
    expect(useCommandLineStore.getState().text).toBe('')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1) // no hidden Delete confirm

    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('compares folder contents: "differs" when they do, "=" only when the trees match', async () => {
    open()
    expect(statusOf('both')).toBe('…')
    await waitFor(() => expect(statusOf('both')).toMatch(/differs/))
    await waitFor(() => expect(statusOf('same-dir')).toBe('='))
    expect(screen.getByText('Different folders: 1')).toBeTruthy()
    expect(util().enumerateFiles).toHaveBeenCalledWith('local-filesystem', ['/l/both'], '')
  })

  it('a folder that cannot be read is "?", not "="', async () => {
    util().enumerateFiles.mockRejectedValue(new Error('EACCES'))
    open()
    await waitFor(() => expect(statusOf('both')).toBe('?'))
  })

  it('formats sizes like the panels (bytes, then MB) and folders as <DIR>', () => {
    open()
    expect(rowText('newL.txt')).toContain('19')
    expect(rowText('newL.txt')).not.toMatch(/19 B/)
    expect(rowText('big.bin')).toContain('52 MB')
    expect(rowText('onlyLdir')).toContain('<DIR>')
  })

  it('Sync shows what it will copy and waits for a yes', async () => {
    open()
    await waitFor(() => expect(statusOf('both')).toMatch(/differs/))
    fireEvent.click(screen.getByRole('button', { name: 'Sync newer/missing →' }))
    expect(toRight).not.toHaveBeenCalled()
    const confirm = screen.getByRole('alertdialog')
    expect(confirm.textContent).toMatch(/Copy 3 items to the right panel/)
    expect(confirm.textContent).toMatch(/onlyLdir, newL\.txt, onlyL\.txt/)
    expect(confirm.textContent).toMatch(/1 folder with different contents is not touched/)

    // Esc backs out of the question first; the dialog stays.
    act(() => useOverlayStore.getState().dismissTop())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(toRight).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '← Sync newer/missing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy 2 items' }))
    expect(toLeft).toHaveBeenCalledWith(['newR.txt', 'onlyR.txt'])
  })

  it('Sync with nothing to copy says so and copies nothing', () => {
    render(
      <DirCompare leftPath="/l" rightPath="/r" leftEntries={[entry('l', 'same.txt', 5, NOW)]}
        rightEntries={[entry('r', 'same.txt', 5, NOW)]} onClose={onClose} onSyncLeftToRight={toRight} onSyncRightToLeft={toLeft} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sync newer/missing →' }))
    expect(screen.getByRole('alertdialog').textContent).toMatch(/Nothing to copy/)
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(toRight).not.toHaveBeenCalled()
  })

  it('shows both paths in the footer, each in its own left-truncated slot', () => {
    open()
    const sides = document.querySelectorAll('[class*="pathSide"]')
    expect(sides).toHaveLength(2)
    expect(sides[0].textContent).toBe('Left: /very/long/path/to/the/left/folder')
    expect(sides[1].textContent).toBe('Right: /very/long/path/to/the/right/folder')
  })
})
