/**
 * UX round 2 (keyboard-only edge cases):
 *  - Compare refuses the Filesystems page; sync never copies drive rows and
 *    compares the full (unfiltered) listing;
 *  - Tab in inline rename / the path field / the bookmark name never strands
 *    the keyboard on chrome; Esc in the bookmark name closes in one press;
 *  - Alt (tap) / Alt+letter reach the menu bar;
 *  - the tree view has a keyboard cursor;
 *  - Enter in the quick filter opens the cursor row in one press;
 *  - nothing can be marked on the Filesystems page;
 *  - Esc in tree view keeps the (invisible) quick filter;
 *  - Help shows the current bindings.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, renderHook, cleanup, act, fireEvent, screen } from '@testing-library/react'
import React from 'react'
import type { Entry } from '../shared/types'
import {
  compareBlocker,
  compareListing,
  syncSourceEntries
} from '../renderer/src/components/dialogs/DirCompare'
import { MenuBar, createAltTapTracker, menuForMnemonic } from '../renderer/src/components/layout/MenuBar'
import { RenameInput } from '../renderer/src/components/panels/EntryRow'
import { DriveBookmarkMenu } from '../renderer/src/components/panels/DriveBookmarkMenu'
import { TreeView, treeKeyTarget, type TreeRowInfo } from '../renderer/src/components/panels/TreeView'
import { QuickFilterBar } from '../renderer/src/components/panels/QuickFilterBar'
import { helpShortcuts } from '../renderer/src/components/dialogs/AboutDialog'
import { useKeyboard, canMarkIn } from '../renderer/src/hooks/useKeyboard'
import { useKeybindingsStore, DEFAULT_KEYBINDINGS } from '../renderer/src/stores/keybindings-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { _resetCommandRegistry } from '../renderer/src/commands/registry'
import { file, dir, setTab, resetPanel, tabOf, selectedNames } from './helpers/ux-nav'

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(e)
  })
  return e
}
function release(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...init }))
  })
}

beforeEach(() => {
  document.body.innerHTML = ''
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
  useKeybindingsStore.setState({ bindings: [...DEFAULT_KEYBINDINGS] })
  useOverlayStore.getState().clear()
  _resetCommandRegistry()
})
afterEach(cleanup)

// ── Compare / sync ────────────────────────────────────────────────────────

describe('compare needs a real folder on both sides', () => {
  const drives: Entry[] = [dir('/'), dir('/home/me')]
  const home = { locationId: null, entries: drives }
  const folder = { locationId: '/w', entries: [file('/w/a.txt')] }

  it('refuses the Filesystems page (either side) and a folder that failed to list', () => {
    expect(compareBlocker(home, folder)).toBe('Open a folder in both panels')
    expect(compareBlocker(folder, home)).toBe('Open a folder in both panels')
    expect(compareBlocker({ ...folder, error: 'EACCES' }, folder)).toBe('Open a folder in both panels')
    expect(compareBlocker(folder, { locationId: '/v', entries: [] })).toBeNull()
  })

  it('sync never hands drive rows to a copy, whatever names are asked for', () => {
    expect(syncSourceEntries(home, folder, ['/', '/home/me'])).toEqual([])
    expect(syncSourceEntries(folder, home, ['a.txt'])).toEqual([])
    expect(syncSourceEntries(folder, { locationId: '/v', entries: [] }, ['a.txt']).map((e) => e.name)).toEqual(['a.txt'])
  })

  it('compares what the folder holds, not what a quick filter shows', () => {
    const all = [file('/w/a.txt'), file('/w/b.txt')]
    const filtered = { locationId: '/w', entries: [all[0]], unfilteredEntries: all }
    expect(compareListing(filtered).map((e) => e.name)).toEqual(['a.txt', 'b.txt'])
    expect(syncSourceEntries(filtered, { locationId: '/v', entries: [] }, ['b.txt']).map((e) => e.name)).toEqual(['b.txt'])
  })
})

// ── Tab / Esc in panel text fields ────────────────────────────────────────

describe('inline rename', () => {
  it('Tab commits the typed name and gives focus back (not to the toolbar)', () => {
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    render(<RenameInput initialName="q" isContainer={false} onCommit={onCommit} onCancel={onCancel} />)
    const input = document.querySelector('input')!
    fireEvent.change(input, { target: { value: 'renamed' } })
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => {
      input.dispatchEvent(e)
    })
    expect(e.defaultPrevented).toBe(true)
    expect(onCommit).toHaveBeenCalledWith('renamed')
  })

  it('keeps leading / trailing spaces, and an unchanged name is no rename', () => {
    const onCommit = vi.fn()
    const onCancel = vi.fn()
    render(<RenameInput initialName="trail " isContainer={false} onCommit={onCommit} onCancel={onCancel} />)
    const input = document.querySelector('input')!
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalled()

    cleanup()
    const commit2 = vi.fn()
    render(<RenameInput initialName="x" isContainer={false} onCommit={commit2} onCancel={() => {}} />)
    const input2 = document.querySelector('input')!
    fireEvent.change(input2, { target: { value: ' lead ' } })
    fireEvent.keyDown(input2, { key: 'Enter' })
    expect(commit2).toHaveBeenCalledWith(' lead ')
  })
})

describe('bookmark name field', () => {
  function mount(onToggle: (open: boolean) => void): void {
    render(
      <DriveBookmarkMenu
        currentLocation="/w/alpha"
        currentLocationId="/w/alpha"
        currentPluginId="local-filesystem"
        onNavigate={() => {}}
        onNavigatePlugin={() => {}}
        isOpen
        onToggle={onToggle}
      />
    )
  }

  it('Esc closes the whole menu in ONE press', async () => {
    const onToggle = vi.fn()
    mount(onToggle)
    fireEvent.click(await screen.findByText('+ Add current folder'))
    const name = screen.getByPlaceholderText('Bookmark name')
    name.focus()
    press('Escape', {}, name)
    expect(onToggle).toHaveBeenCalledWith(false)
    expect(document.activeElement).not.toBe(name)
  })

  it('Tab stays in the field', async () => {
    mount(() => {})
    fireEvent.click(await screen.findByText('+ Add current folder'))
    const name = screen.getByPlaceholderText('Bookmark name')
    name.focus()
    const e = press('Tab', {}, name)
    expect(e.defaultPrevented).toBe(true)
  })
})

describe('focus stranded on chrome', () => {
  it('Tab on a toolbar button switches panels and lets go of the button', () => {
    renderHook(() => useKeyboard({}))
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    const e = press('Tab', {}, button)
    expect(e.defaultPrevented).toBe(true)
    expect(document.activeElement).not.toBe(button)
    expect(useAppStore.getState().activePanel).toBe('right')
  })

  it('Esc on a toolbar button gives the keyboard back to the panels', () => {
    renderHook(() => useKeyboard({}))
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    press('Escape', {}, button)
    expect(document.activeElement).not.toBe(button)
  })
})

// ── Menu bar ──────────────────────────────────────────────────────────────

describe('menu bar from the keyboard', () => {
  it('a lone Alt tap counts; Alt+key, Ctrl+Alt or a repeat does not', () => {
    const t = createAltTapTracker()
    t.keyDown({ key: 'Alt', ctrlKey: false, shiftKey: false, metaKey: false, repeat: false })
    expect(t.keyUp({ key: 'Alt' })).toBe(true)
    t.keyDown({ key: 'Alt', ctrlKey: false, shiftKey: false, metaKey: false, repeat: false })
    t.keyDown({ key: 'F7', ctrlKey: false, shiftKey: false, metaKey: false, repeat: false })
    expect(t.keyUp({ key: 'Alt' })).toBe(false)
    t.keyDown({ key: 'Alt', ctrlKey: true, shiftKey: false, metaKey: false, repeat: false })
    expect(t.keyUp({ key: 'Alt' })).toBe(false)
  })

  it('mnemonics are the first letters of the menus', () => {
    expect(['f', 'M', 'v', 't'].map(menuForMnemonic)).toEqual(['File', 'Mark', 'View', 'Tools'])
    expect(menuForMnemonic('z')).toBeNull()
  })

  it('tapping Alt focuses File; ↓ opens it; tapping Alt again lets go', () => {
    render(<MenuBar onAction={() => {}} />)
    press('Alt', { altKey: true })
    release('Alt')
    const fileButton = screen.getAllByRole('menuitem').find((b) => b.textContent === 'File')!
    expect(document.activeElement).toBe(fileButton)
    press('ArrowDown', {}, fileButton)
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    press('Escape', {}, document.activeElement!)
    expect(document.querySelector('[role="menu"]')).toBeNull()
    fileButton.focus()
    press('Alt', { altKey: true })
    release('Alt')
    expect(document.activeElement).not.toBe(fileButton)
  })

  it('Esc / Tab on a focused bar button (no menu open) hand the keyboard back', () => {
    render(<MenuBar onAction={() => {}} />)
    const fileButton = screen.getAllByRole('menuitem').find((b) => b.textContent === 'File')!
    fileButton.focus()
    press('Tab', {}, fileButton)
    expect(document.activeElement).not.toBe(fileButton)
  })

  it('Alt+V opens the View menu, unless Alt+V is bound to a command', () => {
    render(<MenuBar onAction={() => {}} />)
    press('v', { altKey: true })
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('View')
    press('Escape', {}, document.activeElement!)

    useKeybindingsStore.setState({ bindings: [...DEFAULT_KEYBINDINGS, { key: 'v', alt: true, action: 'refresh' }] })
    press('v', { altKey: true })
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('does nothing while a dialog is open', () => {
    render(<MenuBar onAction={() => {}} />)
    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    press('Alt', { altKey: true })
    release('Alt')
    press('f', { altKey: true })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement?.closest('[role="menubar"]')).toBeNull()
  })
})

// ── Tree view ─────────────────────────────────────────────────────────────

describe('tree view keyboard', () => {
  const rows: TreeRowInfo[] = [
    { depth: 0, expanded: true, hasChildren: true },
    { depth: 1, expanded: false, hasChildren: true },
    { depth: 1, expanded: false, hasChildren: false },
    { depth: 0, expanded: false, hasChildren: true }
  ]

  it('maps keys to moves, expand / collapse and open', () => {
    expect(treeKeyTarget('ArrowDown', 0, rows)).toEqual({ kind: 'move', index: 1 })
    expect(treeKeyTarget('ArrowDown', 3, rows)).toEqual({ kind: 'move', index: 3 })
    expect(treeKeyTarget('End', 0, rows)).toEqual({ kind: 'move', index: 3 })
    expect(treeKeyTarget('ArrowRight', 1, rows)).toEqual({ kind: 'toggle' })
    expect(treeKeyTarget('ArrowRight', 0, rows)).toEqual({ kind: 'move', index: 1 })
    expect(treeKeyTarget('ArrowLeft', 2, rows)).toEqual({ kind: 'move', index: 0 })
    expect(treeKeyTarget('ArrowLeft', 0, rows)).toEqual({ kind: 'toggle' })
    expect(treeKeyTarget('Enter', 2, rows)).toEqual({ kind: 'open' })
    expect(treeKeyTarget('F8', 2, rows)).toBeNull()
  })

  it('shows a cursor and drives it from the keyboard in the active panel', async () => {
    const readDirectory = window.api.plugins.readDirectory as unknown as ReturnType<typeof vi.fn>
    readDirectory.mockResolvedValueOnce({ entries: [dir('/w/a'), dir('/w/b'), file('/w/f')], location: '/w', parentId: '/' })
    const onNavigate = vi.fn()
    render(
      <div data-panel="left" data-active="true">
        <TreeView pluginId="local-filesystem" locationId="/w" onNavigate={onNavigate} />
      </div>
    )
    await screen.findByText('b')
    const cursorName = (): string | null | undefined =>
      document.querySelector('[data-tree-cursor="true"]')?.getAttribute('data-tree-name')
    expect(cursorName()).toBe('a')
    press('ArrowDown')
    expect(cursorName()).toBe('b')
    press('Enter')
    expect(onNavigate).toHaveBeenCalledWith('/w/b')
  })

  it('ignores keys while its panel is not the active one', async () => {
    const readDirectory = window.api.plugins.readDirectory as unknown as ReturnType<typeof vi.fn>
    readDirectory.mockResolvedValueOnce({ entries: [dir('/w/a'), dir('/w/b')], location: '/w', parentId: '/' })
    render(
      <div data-panel="right" data-active="false">
        <TreeView pluginId="local-filesystem" locationId="/w" onNavigate={() => {}} />
      </div>
    )
    await screen.findByText('b')
    press('ArrowDown')
    expect(document.querySelector('[data-tree-cursor="true"]')?.getAttribute('data-tree-name')).toBe('a')
  })
})

// ── Quick filter, marking, Esc in hidden views ────────────────────────────

describe('quick filter Enter', () => {
  it('opens the cursor row in one press and keeps the filter', () => {
    setTab('left', { locationId: '/w', entries: [dir('/w/fav'), file('/w/x')], cursorIndex: 1 })
    const onActivate = vi.fn()
    renderHook(() => useKeyboard({ onActivate, onGoUp: vi.fn() }))
    act(() => {
      usePanelStore.getState().setFilter('left', 'fav')
    })
    render(<QuickFilterBar panelId="left" />)
    const input = document.querySelector('[data-quick-filter]') as HTMLInputElement
    input.focus()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(onActivate.mock.calls[0][0]).toMatchObject({ id: '/w/fav' })
    expect(tabOf('left').filter).toBe('fav')
  })
})

describe('Filesystems page', () => {
  it('nothing can be marked there', () => {
    expect(canMarkIn({ locationId: null })).toBe(false)
    expect(canMarkIn({ locationId: '/w' })).toBe(true)
    setTab('left', { locationId: null, entries: [dir('/'), dir('/home/me')], cursorIndex: 0 })
    renderHook(() => useKeyboard({}))
    press(' ')
    press('Insert')
    press('*', { code: 'NumpadMultiply' })
    press('ArrowDown', { shiftKey: true })
    expect(selectedNames('left')).toEqual([])
  })
})

describe('Esc in tree view', () => {
  it('keeps the quick filter of the list it cannot see', () => {
    setTab('left', { locationId: '/w', entries: [file('/w/abc'), file('/w/xyz')], cursorIndex: 1 })
    act(() => {
      usePanelStore.getState().setFilter('left', 'a')
    })
    useAppStore.setState({ leftViewMode: 'tree' })
    renderHook(() => useKeyboard({}))
    press('Escape')
    expect(tabOf('left').filter).toBe('a')
    useAppStore.setState({ leftViewMode: 'brief' })
    press('Escape')
    expect(tabOf('left').filter).toBe('')
  })
})

// ── Help ──────────────────────────────────────────────────────────────────

describe('Help shortcuts', () => {
  it('follow the current bindings', () => {
    const defaults = helpShortcuts(DEFAULT_KEYBINDINGS)
    expect(defaults).toContainEqual(['F5 / F6', 'Copy / Move to other panel'])
    const rebound = DEFAULT_KEYBINDINGS.map((b) =>
      b.action === 'copy' ? { ...b, key: 'y', ctrl: true, shift: true } : b.action === 'mkdir' ? { ...b, key: 'F5' } : b
    )
    const rows = helpShortcuts(rebound)
    expect(rows).toContainEqual(['Ctrl+Shift+Y / F6', 'Copy / Move to other panel'])
    expect(rows).toContainEqual(['F5 / F8', 'New folder / Delete'])
  })
})
