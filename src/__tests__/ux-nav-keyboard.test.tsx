/**
 * Keyboard and focus rules of the panels (UX report #3, #5, #18 and friends):
 *  - a mouse click on chrome does not keep the keyboard,
 *  - nothing acts on a file list that is not on screen,
 *  - Shift+Home/End/PgUp/PgDn select,
 *  - a bound chord wins over the built-in navigation,
 *  - Esc closes a dialog in one press even from a text field.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { useKeyboard, shouldReleaseFocus } from '../renderer/src/hooks/useKeyboard'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { useKeybindingsStore, DEFAULT_KEYBINDINGS } from '../renderer/src/stores/keybindings-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { registerCommand, _resetCommandRegistry } from '../renderer/src/commands/registry'
import { chordProblem } from '../renderer/src/commands/catalog'
import { file, dir, setTab, resetPanel, tabOf, selectedNames, cursorName } from './helpers/ux-nav'

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(e)
  })
  return e
}

const names = ['a', 'b', 'c', 'd', 'e', 'f']
let onActivate: ReturnType<typeof vi.fn>
let deleted: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
  useKeybindingsStore.setState({ bindings: [...DEFAULT_KEYBINDINGS] })
  useOverlayStore.getState().clear()
  _resetCommandRegistry()
  deleted = vi.fn()
  registerCommand('delete', deleted)
  setTab('left', { locationId: '/w', entries: names.map((n) => file(`/w/${n}`)), cursorIndex: 1 })
  onActivate = vi.fn()
  renderHook(() => useKeyboard({ onActivate, onGoUp: vi.fn() }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('a mouse click on chrome gives the keyboard back to the panels', () => {
  function clickButton(extra: (b: HTMLButtonElement) => void = () => {}): HTMLButtonElement {
    const button = document.createElement('button')
    extra(button)
    document.body.appendChild(button)
    button.focus()
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      vi.runAllTimers()
    })
    return button
  }

  it('after clicking a tab / + / drive button, Enter opens the file under the cursor', () => {
    const clicks = vi.fn()
    const button = clickButton((b) => b.addEventListener('click', clicks))
    expect(clicks).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(document.body)

    press('ArrowDown')
    press('Enter')
    expect(onActivate).toHaveBeenCalledWith(expect.objectContaining({ name: 'b' }))
    // …and Space selects, Tab switches panels.
    press(' ')
    expect(selectedNames('left')).toEqual(['b'])
    press('Tab')
    expect(useAppStore.getState().activePanel).toBe('right')
    expect(button.isConnected).toBe(true)
  })

  it('still releases focus when the click handler stops propagation', () => {
    clickButton((b) => b.addEventListener('click', (e) => e.stopPropagation()))
    expect(document.activeElement).toBe(document.body)
  })

  it('keyboard activation of a button keeps focus on it', () => {
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      vi.runAllTimers()
    })
    expect(document.activeElement).toBe(button)
  })

  it('leaves text fields, dialogs and open menus alone', () => {
    const input = document.createElement('input')
    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    const inDialog = document.createElement('button')
    dialog.appendChild(inDialog)
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    const item = document.createElement('button')
    menu.appendChild(item)
    const plain = document.createElement('button')
    document.body.append(input, dialog, menu, plain)

    expect(shouldReleaseFocus(input)).toBe(false)
    expect(shouldReleaseFocus(inDialog)).toBe(false)
    expect(shouldReleaseFocus(item)).toBe(false)
    expect(shouldReleaseFocus(document.body)).toBe(false)
    expect(shouldReleaseFocus(plain)).toBe(true)
  })
})

describe('tree / info / quick view: the hidden list is off limits', () => {
  beforeEach(() => {
    useAppStore.getState().setViewMode('left', 'info')
  })

  it('arrows, Home/End and paging do not move the invisible cursor', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp']) press(key)
    expect(tabOf('left').cursorIndex).toBe(1)
  })

  it('Insert, Space and numpad * do not select invisible rows', () => {
    press('Insert')
    press(' ')
    press('*', { code: 'NumpadMultiply' })
    expect(tabOf('left').selectedEntryIds.size).toBe(0)
    expect(tabOf('left').cursorIndex).toBe(1)
  })

  it('Enter opens nothing and F8 deletes nothing', () => {
    press('Enter')
    expect(onActivate).not.toHaveBeenCalled()
    press('F8')
    press('Delete')
    expect(deleted).not.toHaveBeenCalled()
  })

  it('Tab still switches panels and view commands still run', () => {
    const viewBrief = vi.fn()
    registerCommand('viewBrief', viewBrief)
    press('1', { ctrlKey: true })
    expect(viewBrief).toHaveBeenCalled()
    press('Tab')
    expect(useAppStore.getState().activePanel).toBe('right')
  })

  it('back in list view the same keys work again', () => {
    useAppStore.getState().setViewMode('left', 'brief')
    press('ArrowDown')
    expect(tabOf('left').cursorIndex).toBe(2)
    press('F8')
    expect(deleted).toHaveBeenCalledTimes(1)
  })
})

describe('Shift + Home / End / PgUp / PgDn select the rows passed over', () => {
  it('Shift+End selects from the cursor to the last file', () => {
    setTab('left', { cursorIndex: 3 }) // "c" (row 0 is "..")
    press('End', { shiftKey: true })
    expect(selectedNames('left')).toEqual(['c', 'd', 'e', 'f'])
    expect(cursorName('left')).toBe('f')
  })

  it('Shift+Home selects from the cursor up to the first file (never "..")', () => {
    setTab('left', { cursorIndex: 3 })
    press('Home', { shiftKey: true })
    expect(selectedNames('left')).toEqual(['a', 'b', 'c'])
    expect(cursorName('left')).toBe('..')
  })

  it('Shift+PageDown selects a page worth of rows', () => {
    setTab('left', { cursorIndex: 1 })
    press('PageDown', { shiftKey: true })
    expect(selectedNames('left')).toEqual(names)
  })

  it('plain Home / End only move', () => {
    press('End')
    expect(cursorName('left')).toBe('f')
    expect(selectedNames('left')).toEqual([])
  })
})

describe('key bindings', () => {
  it('a chord bound to a command wins over the built-in key handling', () => {
    const palette = vi.fn()
    registerCommand('commandPalette', palette)
    useKeybindingsStore.setState({
      bindings: [...DEFAULT_KEYBINDINGS, { key: 'Home', alt: true, action: 'commandPalette' }]
    })
    setTab('left', { cursorIndex: 4 })
    const e = press('Home', { altKey: true })
    expect(palette).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(true)
    expect(tabOf('left').cursorIndex).toBe(4) // the cursor did not jump to the top
  })

  it('the editor accepts modified navigation keys but refuses the bare ones', () => {
    const none: never[] = []
    expect(chordProblem({ key: 'Home', alt: true }, -1, none)).toBeNull()
    expect(chordProblem({ key: 'Insert', ctrl: true }, -1, none)).toBeNull()
    expect(chordProblem({ key: 'Home' }, -1, none)).toMatch(/reserved/)
    expect(chordProblem({ key: 'End', shift: true }, -1, none)).toMatch(/reserved/)
    expect(chordProblem({ key: 'Tab' }, -1, none)).toMatch(/reserved/)
  })

  it('F10 quits by default, as the function key bar says', () => {
    const quit = vi.fn()
    registerCommand('quit', quit)
    press('F10')
    expect(quit).toHaveBeenCalledTimes(1)
  })
})

describe('Esc inside a dialog', () => {
  it('closes the dialog in ONE press even while a text field has focus', () => {
    const onEscape = vi.fn()
    useOverlayStore.getState().push({ id: 'dlg', onEscape })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    const input = document.createElement('input')
    input.type = 'number'
    dialog.appendChild(input)
    document.body.appendChild(dialog)
    input.focus()

    press('Escape', {}, input)
    expect(onEscape).toHaveBeenCalledTimes(1)
    expect(useOverlayStore.getState().overlays).toHaveLength(0)
  })

  it('outside a dialog, Esc in a text field still just leaves the field', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    press('Escape', {}, input)
    expect(document.activeElement).toBe(document.body)
  })
})

describe('Enter on the Filesystems page', () => {
  it('opens the bookmark row the quick filter left under the cursor', async () => {
    vi.useRealTimers()
    useBookmarksStore.setState({
      bookmarks: [
        { id: 'b1', name: 'Alpha', path: '/w/alpha', pluginId: 'local-filesystem' },
        { id: 'b2', name: 'Long', path: '/w/long', pluginId: 'local-filesystem' }
      ]
    })
    setTab('left', { locationId: null, entries: [dir('/', { name: '/ (root)' })], cursorIndex: 0 })
    usePanelStore.getState().setFilter('left', 'lon')
    vi.mocked(window.api.plugins.readDirectory).mockResolvedValue({
      entries: [],
      location: '/w/long',
      parentId: '/w',
      extraColumns: []
    })
    press('Enter')
    await vi.waitFor(() => expect(tabOf('left').locationId).toBe('/w/long'))
  })
})
