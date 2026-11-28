/**
 * Regressions from the review pass: keys leaking behind dialogs, the command
 * line eating shortcuts and typed text, navigation races, and bindings that
 * could never work.
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, renderHook, fireEvent, screen } from '@testing-library/react'
import { useKeyboard, passesToPanel } from '../renderer/src/hooks/useKeyboard'
import { usePanelStore, parentOffset } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { useCommandLineStore } from '../renderer/src/stores/command-line-store'
import { CommandLine } from '../renderer/src/components/layout/CommandLine'
import { chordProblem } from '../renderer/src/commands/catalog'
import { DEFAULT_KEYBINDINGS } from '../renderer/src/stores/keybindings-store'
import { registerCommands, _resetCommandRegistry } from '../renderer/src/commands/registry'
import type { Entry } from '../shared/types/entry'

const entry = (id: string, isContainer = false): Entry => ({
  id,
  name: id.split('/').pop() || id,
  isContainer,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: isContainer ? 'folder' : 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

const listing = (locationId: unknown) => ({
  entries: [
    entry(`${locationId}/docs`, true),
    entry(`${locationId}/a.txt`),
    entry(`${locationId}/b.txt`)
  ],
  location: String(locationId),
  parentId: null,
  extraColumns: []
})

const tabOf = (id: 'left' | 'right') => usePanelStore.getState().getActiveTab(id)
const key = (init: KeyboardEventInit): KeyboardEvent =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

beforeEach(async () => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  _resetCommandRegistry()
  useOverlayStore.setState({ overlays: [] })
  useCommandLineStore.setState({
    text: '',
    summoned: false,
    focusRequest: 0,
    output: null,
    history: []
  })
  useAppStore.setState({ activePanel: 'left' })
  vi.mocked(window.api.plugins.readDirectory).mockImplementation(async (_p, id) => listing(id))
  vi.mocked(window.api.plugins.exists).mockResolvedValue(true)
  for (const id of ['left', 'right'] as const) {
    const t = usePanelStore.getState().getActiveTab(id)
    usePanelStore.setState({
      [id]: {
        tabs: [
          {
            ...t,
            pluginId: 'local-filesystem',
            history: [],
            historyIndex: -1,
            filter: '',
            unfilteredEntries: null
          }
        ],
        activeTabId: t.id
      }
    })
  }
  await usePanelStore.getState().navigate('left', '/a')
  await usePanelStore.getState().navigate('right', '/r')
})

describe('passesToPanel (keys that leave the command line / filter)', () => {
  const yes: KeyboardEventInit[] = [
    { key: 'F5' },
    { key: 'PageDown' },
    { key: 'Insert' },
    { key: 'ArrowLeft', altKey: true },
    { key: 'u', ctrlKey: true },
    { key: 'Tab', ctrlKey: true },
    { key: '\\', ctrlKey: true },
    { key: 'P', ctrlKey: true, shiftKey: true }
  ]
  const no: KeyboardEventInit[] = [
    { key: 'a' },
    { key: 'a', ctrlKey: true },
    { key: 'v', ctrlKey: true },
    { key: 'ArrowLeft', ctrlKey: true },
    { key: 'Backspace', ctrlKey: true },
    { key: 'p', ctrlKey: true },
    { key: 'e', ctrlKey: true },
    { key: 'Enter', ctrlKey: true },
    { key: 'ArrowDown' }
  ]
  it.each(yes)('passes %o', (init) => expect(passesToPanel(key(init))).toBe(true))
  it.each(no)('keeps %o', (init) => expect(passesToPanel(key(init))).toBe(false))
})

describe('panel keys behind a dialog', () => {
  it('do nothing while a modal is open, and work again once it closes', () => {
    const copy = vi.fn()
    registerCommands({ copy })
    renderHook(() => useKeyboard({ onGoUp: vi.fn() }))
    const before = tabOf('left').cursorIndex

    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    const button = document.createElement('button')
    modal.appendChild(button)
    document.body.appendChild(modal)
    button.focus()

    for (const init of [
      { key: 'ArrowDown' },
      { key: 'F5' },
      { key: 'Backspace' },
      { key: 'Insert' }
    ]) {
      window.dispatchEvent(key(init))
    }
    expect(tabOf('left').cursorIndex).toBe(before)
    expect(tabOf('left').selectedEntryIds.size).toBe(0)
    expect(copy).not.toHaveBeenCalled()

    modal.remove()
    window.dispatchEvent(key({ key: 'F5' }))
    expect(copy).toHaveBeenCalledTimes(1)
  })

  it('an overlay-store dialog blocks too, but Escape still closes it', () => {
    const onEscape = vi.fn()
    useOverlayStore.getState().push({ id: 'settings', onEscape })
    renderHook(() => useKeyboard())
    const before = tabOf('left').cursorIndex
    window.dispatchEvent(key({ key: 'ArrowDown' }))
    expect(tabOf('left').cursorIndex).toBe(before)
    window.dispatchEvent(key({ key: 'Escape' }))
    expect(onEscape).toHaveBeenCalled()
  })
})

describe('command line component', () => {
  function mount(): HTMLInputElement {
    render(<CommandLine />)
    return screen.getByRole('textbox') as HTMLInputElement
  }

  it('arrows move the file cursor and keep the typed text', () => {
    useCommandLineStore.setState({ text: 'cat', history: ['echo old'] })
    const input = mount()
    const before = tabOf('left').cursorIndex
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(tabOf('left').cursorIndex).toBe(before + 2)
    expect(useCommandLineStore.getState().text).toBe('cat')
  })

  it('Ctrl+Up / Ctrl+Down walk history and give the draft back', () => {
    useCommandLineStore.setState({ text: 'dra', history: ['newest', 'older'] })
    const input = mount()
    fireEvent.keyDown(input, { key: 'ArrowUp', ctrlKey: true })
    expect(useCommandLineStore.getState().text).toBe('newest')
    fireEvent.keyDown(input, { key: 'ArrowUp', ctrlKey: true })
    expect(useCommandLineStore.getState().text).toBe('older')
    fireEvent.keyDown(input, { key: 'ArrowDown', ctrlKey: true })
    fireEvent.keyDown(input, { key: 'ArrowDown', ctrlKey: true })
    expect(useCommandLineStore.getState().text).toBe('dra')
  })

  it('Ctrl+Shift+P is not swallowed as "insert path"', () => {
    const input = mount()
    fireEvent.keyDown(input, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(useCommandLineStore.getState().text).toBe('')
  })

  it('cd to a missing folder says so and does not navigate', async () => {
    vi.mocked(window.api.plugins.exists).mockResolvedValue(false)
    useCommandLineStore.setState({ text: 'cd nope' })
    const input = mount()
    fireEvent.keyDown(input, { key: 'Enter' })
    await vi.waitFor(() => expect(window.api.plugins.exists).toHaveBeenCalled())
    expect(tabOf('left').locationId).toBe('/a')
  })

  it('refuses to run a shell command without a real local folder', async () => {
    const s = usePanelStore.getState()
    const t = s.getActiveTab('left')
    usePanelStore.setState({
      left: { ...s.left, tabs: [{ ...t, locationId: null, locationDisplay: 'Filesystems' }] }
    })
    useCommandLineStore.setState({ text: 'ls' })
    fireEvent.keyDown(mount(), { key: 'Enter' })
    await Promise.resolve()
    expect(window.api.util.runCommand).not.toHaveBeenCalled()
  })

  it('output outlives the line being dismissed', () => {
    useCommandLineStore.setState({ text: 'x', output: { text: 'result', isError: false } })
    const input = mount()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useCommandLineStore.getState().text).toBe('')
    expect(useCommandLineStore.getState().output?.text).toBe('result')
  })
})

describe('navigation races and filters', () => {
  it('a slow earlier listing does not overwrite a later one', async () => {
    let releaseSlow: (v: ReturnType<typeof listing>) => void = () => {}
    vi.mocked(window.api.plugins.readDirectory).mockImplementationOnce(
      () => new Promise((res) => (releaseSlow = res))
    )
    const slow = usePanelStore.getState().navigate('left', '/slow')
    await usePanelStore.getState().navigate('left', '/fast')
    releaseSlow(listing('/slow'))
    await slow
    expect(tabOf('left').locationId).toBe('/fast')
  })

  it('a listing that arrives after Ctrl+U follows its tab to the other panel', async () => {
    let release: (v: ReturnType<typeof listing>) => void = () => {}
    vi.mocked(window.api.plugins.readDirectory).mockImplementationOnce(
      () => new Promise((res) => (release = res))
    )
    const pending = usePanelStore.getState().navigate('left', '/a/docs')
    usePanelStore.getState().swapPanels()
    release(listing('/a/docs'))
    await pending
    expect(tabOf('right').locationId).toBe('/a/docs')
    expect(tabOf('right').isLoading).toBe(false)
    expect(tabOf('left').locationId).toBe('/r')
  })

  it('a new tab opened from a filtered panel gets the whole listing', () => {
    usePanelStore.getState().setFilter('left', 'a.txt')
    usePanelStore.getState().addTab('left')
    expect(tabOf('left').filter).toBe('')
    expect(tabOf('left').entries).toHaveLength(3)
  })

  it('a local folder named with "::" is a folder, not an archive', async () => {
    await usePanelStore.getState().navigate('left', '/home/u/Foo::Bar')
    expect(tabOf('left').pluginId).toBe('local-filesystem')
    expect(window.api.plugins.readDirectory).toHaveBeenLastCalledWith(
      'local-filesystem',
      '/home/u/Foo::Bar'
    )
  })

  it('cursor index helper still agrees after the changes', () => {
    expect(parentOffset(tabOf('left'))).toBe(1)
  })
})

describe('chordProblem (keybinding editor)', () => {
  const idx = DEFAULT_KEYBINDINGS.findIndex((b) => b.action === 'swapPanels')
  it('refuses navigation keys, bare letters and taken chords', () => {
    expect(chordProblem({ key: 'Tab' }, idx, DEFAULT_KEYBINDINGS)).toMatch(/reserved/)
    expect(chordProblem({ key: 'Enter', ctrl: true }, idx, DEFAULT_KEYBINDINGS)).toMatch(/reserved/)
    expect(chordProblem({ key: 'a' }, idx, DEFAULT_KEYBINDINGS)).toMatch(/Ctrl or Alt/)
    expect(chordProblem({ key: 'F5' }, idx, DEFAULT_KEYBINDINGS)).toMatch(/already Copy/)
  })
  it('accepts a free chord and re-pressing its own', () => {
    expect(chordProblem({ key: 'u', ctrl: true }, idx, DEFAULT_KEYBINDINGS)).toBeNull()
    expect(chordProblem({ key: 'F11', ctrl: true }, idx, DEFAULT_KEYBINDINGS)).toBeNull()
  })
})
