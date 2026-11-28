/**
 * UX walkthrough regressions, command line (renderer):
 * cd from archives / the Filesystems page, usable text only from the insert
 * shortcuts, history from the panel, a running command that can be stopped
 * and never disables the line, an empty line that never swallows panel keys,
 * no focus theft, output drawer that opens at the end and scrolls by keyboard.
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  describeCommandResult,
  parseCd,
  parseShellCd,
  shellCdProbe
} from '../renderer/src/utils/command-line'
import {
  useCommandLineStore,
  insertIntoCommandLine,
  handlePanelHistoryKey
} from '../renderer/src/stores/command-line-store'
import { CommandLine, changeDirectory } from '../renderer/src/components/layout/CommandLine'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { panelsShowingSavedEntry } from '../renderer/src/services/entry-saved-refresh'
import type { Entry } from '../shared/types/entry'

const entry = (id: string, name: string, isContainer = false): Entry => ({
  id,
  name,
  isContainer,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: isContainer ? 'folder' : 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

function seed(
  panelId: 'left' | 'right',
  patch: { pluginId: string; locationId: string | null; locationDisplay?: string; entries?: Entry[]; cursorIndex?: number }
): void {
  const s = usePanelStore.getState()
  const tab = s.getActiveTab(panelId)
  usePanelStore.setState({
    [panelId]: {
      ...s[panelId],
      tabs: s[panelId].tabs.map((t) =>
        t.id === tab.id
          ? { ...t, entries: [], cursorIndex: 0, locationDisplay: patch.locationId ?? 'Filesystems', ...patch }
          : t
      )
    }
  } as never)
}

const api = (): typeof window.api => window.api
const util = (): Record<string, ReturnType<typeof vi.fn>> => api().util as never
const plugins = (): Record<string, ReturnType<typeof vi.fn>> => api().plugins as never

let navigate: ReturnType<typeof vi.fn>
let navigateWithPlugin: ReturnType<typeof vi.fn>
let goBack: ReturnType<typeof vi.fn>
let toasts: string[]

vi.mock('../renderer/src/components/layout/Toast', async (orig) => {
  const real = await orig<typeof import('../renderer/src/components/layout/Toast')>()
  return { ...real, showToast: (text: string) => (globalThis as never as { __toasts: string[] }).__toasts.push(text) }
})

beforeEach(() => {
  toasts = []
  ;(globalThis as never as { __toasts: string[] }).__toasts = toasts
  useCommandLineStore.setState({
    text: '', summoned: false, focusRequest: 0, output: null, running: null, history: [], historyIndex: -1, draft: ''
  })
  useOverlayStore.setState({ overlays: [] })
  useAppStore.setState({ activePanel: 'left' })
  document.body.innerHTML = ''
  navigate = vi.fn().mockResolvedValue(undefined)
  navigateWithPlugin = vi.fn().mockResolvedValue(undefined)
  goBack = vi.fn().mockResolvedValue(undefined)
  usePanelStore.setState({ navigate, navigateWithPlugin, goBack, refresh: vi.fn().mockResolvedValue(undefined) } as never)
  seed('left', { pluginId: 'local-filesystem', locationId: '/home/u/work' })
  seed('right', { pluginId: 'local-filesystem', locationId: '/tmp' })
  util().getHomeDir.mockResolvedValue('/home/u')
  util().runCommand.mockReset().mockResolvedValue({ stdout: '', stderr: '', code: 0 })
  util().cancelCommand.mockClear()
  plugins().exists.mockReset().mockResolvedValue(true)
  plugins().statEntry.mockReset().mockResolvedValue({ size: 0, modifiedAt: 0, isDirectory: true })
})

describe('describeCommandResult', () => {
  const base = { stdout: '', stderr: '', code: 0 }
  it('plain output, and a failure that keeps its output', () => {
    expect(describeCommandResult({ ...base, stdout: 'hi\n' })).toEqual({ text: 'hi', isError: false, notice: null })
    const failed = describeCommandResult({ stdout: 'out\n', stderr: 'err\n', code: 2 })
    expect(failed.isError).toBe(true)
    expect(failed.text).toBe('out\nerr\n[exit code 2]')
  })
  it('a silent failure is a one-line notice, a silent success is nothing', () => {
    expect(describeCommandResult({ ...base, code: 3 })).toEqual({ text: '', isError: true, notice: 'Command exited with code 3' })
    expect(describeCommandResult(base)).toEqual({ text: '', isError: false, notice: null })
  })
  it('cancel, outside kill, truncation and a missing shell each say what happened', () => {
    expect(describeCommandResult({ ...base, code: 130, cancelled: true }).notice).toBe('Command cancelled')
    const cancelledWithOutput = describeCommandResult({ ...base, stdout: 'partial', code: 130, cancelled: true })
    expect(cancelledWithOutput).toMatchObject({ text: 'partial\n[cancelled]', isError: false })
    expect(describeCommandResult({ ...base, code: 1, signal: 'SIGKILL' }).notice).toMatch(/terminated \(SIGKILL\)/)
    const big = describeCommandResult({ ...base, stdout: '1\n2\n', truncated: true })
    expect(big.isError).toBe(false) // a capped output is not a failed command
    expect(big.text).toMatch(/\[output truncated/)
    expect(describeCommandResult({ ...base, code: 1, spawnError: 'spawn zzz ENOENT' }).notice).toMatch(/Could not start the shell/)
    for (const r of [{ ...base, code: 130, cancelled: true }, { ...base, code: 1, signal: 'SIGTERM' }]) {
      expect(describeCommandResult(r).notice).not.toMatch(/exited with code/)
    }
  })
})

describe('cd parsing', () => {
  it('leaves shell-only arguments to the shell, and compound commands alone', () => {
    expect(parseCd('cd $HOME')).toBeNull()
    expect(parseShellCd('cd $HOME')).toBe('$HOME')
    expect(parseShellCd('cd "$XDG_DATA_HOME/app"')).toBe('"$XDG_DATA_HOME/app"')
    expect(parseShellCd('cd ~root')).toBe('~root')
    expect(parseShellCd('cd sub')).toBeNull() // plain cd: parseCd's job
    expect(parseShellCd('cd ~/docs')).toBeNull()
    expect(parseShellCd('cd $X && make')).toBeNull()
    expect(parseShellCd('cd $X; rm -rf y')).toBeNull()
    expect(shellCdProbe('$HOME', false)).toBe('cd $HOME && pwd')
  })
})

describe('changeDirectory from anywhere', () => {
  it('local folder: relative and "-" as before; a file is "Not a folder", not raw ENOTDIR', async () => {
    await changeDirectory('left', 'src')
    expect(navigate).toHaveBeenCalledWith('left', '/home/u/work/src')
    await changeDirectory('left', '-')
    expect(goBack).toHaveBeenCalledWith('left')

    navigate.mockClear()
    plugins().statEntry.mockResolvedValue({ size: 3, modifiedAt: 0, isDirectory: false })
    await changeDirectory('left', '../a.txt')
    expect(navigate).not.toHaveBeenCalled()
    expect(toasts.at(-1)).toBe('Not a folder: ../a.txt')

    plugins().exists.mockResolvedValue(false)
    await changeDirectory('left', 'nope')
    expect(toasts.at(-1)).toBe('No such folder: nope')
  })

  it('inside an archive: relative paths walk the archive, ".." at its root leaves it', async () => {
    seed('left', { pluginId: 'archive', locationId: '/t/plain.zip::sub/', locationDisplay: '[plain.zip]/sub' })
    await changeDirectory('left', 'deep')
    expect(plugins().statEntry).toHaveBeenCalledWith('archive', '/t/plain.zip::sub/deep/')
    expect(navigate).toHaveBeenLastCalledWith('left', '/t/plain.zip::sub/deep/')
    await changeDirectory('left', '..')
    expect(navigate).toHaveBeenLastCalledWith('left', '/t/plain.zip::')

    await changeDirectory('left', '../..') // out of the archive
    expect(navigateWithPlugin).toHaveBeenLastCalledWith('left', 'local-filesystem', '/t')
    await changeDirectory('left', '../../other')
    expect(navigateWithPlugin).toHaveBeenLastCalledWith('left', 'local-filesystem', '/t/other')
  })

  it('inside an archive and on the Filesystems page: a full path or ~ goes there', async () => {
    seed('left', { pluginId: 'archive', locationId: '/t/plain.zip::', locationDisplay: '[plain.zip]' })
    await changeDirectory('left', '/var/log')
    expect(navigateWithPlugin).toHaveBeenLastCalledWith('left', 'local-filesystem', '/var/log')

    seed('left', { pluginId: 'local-filesystem', locationId: null })
    await changeDirectory('left', '~/docs')
    expect(navigate).toHaveBeenLastCalledWith('left', '/home/u/docs')
    await changeDirectory('left', '')
    expect(navigate).toHaveBeenLastCalledWith('left', '/home/u')
    navigate.mockClear()
    await changeDirectory('left', 'relative')
    expect(navigate).not.toHaveBeenCalled()
    expect(toasts.at(-1)).toMatch(/full path/)
  })
})

describe('insert shortcuts only ever insert text a shell can use', () => {
  it('local folder: name, path, dir', () => {
    seed('left', {
      pluginId: 'local-filesystem', locationId: '/home/u', cursorIndex: 1,
      entries: [entry('/home/u/my notes.txt', 'my notes.txt')]
    })
    insertIntoCommandLine('name')
    insertIntoCommandLine('path')
    insertIntoCommandLine('dir')
    expect(useCommandLineStore.getState().text).toBe(`'my notes.txt' '/home/u/my notes.txt' /home/u `)
  })

  it('archive: the name is fine; path and dir insert nothing (never `x.zip::a.txt` or `[x.zip]`)', () => {
    seed('left', {
      pluginId: 'archive', locationId: '/t/x.zip::', locationDisplay: '[x.zip]', cursorIndex: 1,
      entries: [entry('/t/x.zip::a.txt', 'a.txt')]
    })
    expect(insertIntoCommandLine('name')).toBe(true)
    expect(insertIntoCommandLine('path')).toBe(false)
    expect(insertIntoCommandLine('dir')).toBe(false)
    expect(useCommandLineStore.getState().text).toBe('a.txt ')
    expect(toasts.join('|')).toMatch(/archive/)
  })

  it('Filesystems page: a row stands for its real folder; the page itself for nothing', () => {
    seed('left', {
      pluginId: 'local-filesystem', locationId: null, locationDisplay: 'Filesystems', cursorIndex: 1,
      entries: [entry('/', '/ (root)', true), entry('/home/u', '~ (u)', true)]
    })
    expect(insertIntoCommandLine('name')).toBe(true)
    expect(insertIntoCommandLine('path')).toBe(true)
    expect(insertIntoCommandLine('dir')).toBe(false)
    expect(useCommandLineStore.getState().text).toBe('/home/u /home/u ')
  })
})

describe('history straight from the file list', () => {
  const key = (init: KeyboardEventInit): KeyboardEvent =>
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })

  it('Ctrl+Up / Ctrl+E recall and summon the line; Ctrl+Down steps back to the draft', () => {
    useCommandLineStore.setState({ history: ['echo three', 'echo two', 'echo one'] })
    const up = key({ key: 'ArrowUp', ctrlKey: true })
    expect(handlePanelHistoryKey(up)).toBe(true)
    expect(up.defaultPrevented).toBe(true)
    expect(useCommandLineStore.getState()).toMatchObject({ text: 'echo three', summoned: true, focusRequest: 1 })
    expect(handlePanelHistoryKey(key({ key: 'e', ctrlKey: true }))).toBe(true)
    expect(useCommandLineStore.getState().text).toBe('echo two')
    expect(handlePanelHistoryKey(key({ key: 'ArrowDown', ctrlKey: true }))).toBe(true)
    expect(handlePanelHistoryKey(key({ key: 'ArrowDown', ctrlKey: true }))).toBe(true)
    expect(useCommandLineStore.getState().text).toBe('')
  })

  it('stays out of the way: no history, plain arrows, a focused text field', () => {
    expect(handlePanelHistoryKey(key({ key: 'ArrowUp', ctrlKey: true }))).toBe(false)
    useCommandLineStore.setState({ history: ['ls'] })
    expect(handlePanelHistoryKey(key({ key: 'ArrowUp' }))).toBe(false)
    expect(handlePanelHistoryKey(key({ key: 'ArrowDown', ctrlKey: true }))).toBe(false) // nothing newer
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    expect(handlePanelHistoryKey(key({ key: 'ArrowUp', ctrlKey: true }))).toBe(false)
    expect(useCommandLineStore.getState().text).toBe('')
  })
})

describe('<CommandLine>', () => {
  const input = (): HTMLInputElement => document.querySelector('[data-command-line]') as HTMLInputElement
  const summon = (text: string): void => act(() => useCommandLineStore.getState().feed(() => text))

  it('does not take focus just because it was mounted, nor under a modal', () => {
    // Summoned earlier, then the bar is re-mounted (Settings ▸ Show command line).
    const first = render(<CommandLine />)
    summon('x')
    expect(document.activeElement).toBe(input())
    first.unmount()
    const other = document.createElement('button')
    document.body.appendChild(other)
    other.focus()
    render(<CommandLine />)
    expect(document.activeElement).toBe(other)

    // A summon while a dialog is open must not pull focus out of it.
    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)
    summon('y')
    expect(document.activeElement).toBe(other)
  })

  it('an empty line lets Enter and Backspace through to the panel (it blurs, the key bubbles on)', () => {
    render(<CommandLine />)
    const seen: string[] = []
    const spy = (e: KeyboardEvent): void => {
      if (!(document.activeElement instanceof HTMLInputElement)) seen.push(e.key)
    }
    window.addEventListener('keydown', spy)
    try {
      for (const k of ['Enter', 'Backspace']) {
        act(() => input().focus())
        fireEvent.keyDown(input(), { key: k })
        expect(document.activeElement).not.toBe(input())
      }
      expect(seen).toEqual(['Enter', 'Backspace'])
      expect(util().runCommand).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', spy)
    }
  })

  it('deleting the last character hands the keyboard back', () => {
    render(<CommandLine />)
    summon('x')
    expect(document.activeElement).toBe(input())
    fireEvent.change(input(), { target: { value: '' } })
    expect(document.activeElement).not.toBe(input())
  })

  it('while a command runs the line stays enabled and keeps what is typed; Esc / Ctrl+C / the button stop it', async () => {
    let finish: (r: unknown) => void = () => {}
    util().runCommand.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    render(<CommandLine />)
    summon('sleep 100')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(useCommandLineStore.getState().running?.command).toBe('sleep 100'))
    const runId = useCommandLineStore.getState().running!.id
    expect(util().runCommand).toHaveBeenCalledWith('sleep 100', '/home/u/work', expect.anything(), runId)
    expect(input().disabled).toBe(false)
    expect(document.activeElement).toBe(input())
    expect(screen.getByRole('status').textContent).toMatch(/Running: sleep 100/)

    fireEvent.change(input(), { target: { value: 'ls' } }) // the next command
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(util().runCommand).toHaveBeenCalledTimes(1)
    expect(toasts.at(-1)).toMatch(/still running/)
    expect(input().value).toBe('ls')

    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(util().cancelCommand).toHaveBeenLastCalledWith(runId)
    expect(input().value).toBe('ls') // Esc stopped the command, not the typing
    fireEvent.keyDown(input(), { key: 'c', ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }))
    expect(util().cancelCommand).toHaveBeenCalledTimes(3)

    await act(async () => {
      finish({ stdout: 'partial\n', stderr: '', code: 130, cancelled: true })
    })
    await waitFor(() => expect(useCommandLineStore.getState().running).toBeNull())
    expect(useCommandLineStore.getState().output).toEqual({ text: 'partial\n[cancelled]', isError: false })
    expect(input().value).toBe('ls')
  })

  it('Esc from the panel: stops the command, then clears a typed line, then closes the output', async () => {
    render(<CommandLine />)
    act(() => useCommandLineStore.setState({ text: 'half typed', summoned: true, output: { text: 'out', isError: false } }))
    const esc = (): void => act(() => useOverlayStore.getState().dismissTop())
    expect(document.activeElement).not.toBe(input())
    esc()
    await waitFor(() => expect(useCommandLineStore.getState().text).toBe(''))
    expect(useCommandLineStore.getState().output).not.toBeNull()
    await waitFor(() => expect(useOverlayStore.getState().overlays).toHaveLength(1))
    esc()
    expect(useCommandLineStore.getState().output).toBeNull()

    act(() => useCommandLineStore.setState({ running: { id: 'r9', command: 'make' } }))
    await waitFor(() => expect(useOverlayStore.getState().overlays).toHaveLength(1))
    esc()
    expect(util().cancelCommand).toHaveBeenLastCalledWith('r9')
  })

  it('cd runs before the "local folder" check: it works inside an archive', async () => {
    seed('left', { pluginId: 'archive', locationId: '/t/plain.zip::sub/', locationDisplay: '[plain.zip]/sub' })
    render(<CommandLine />)
    summon('cd ..')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('left', '/t/plain.zip::'))
    expect(util().runCommand).not.toHaveBeenCalled()

    summon('ls')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(toasts.at(-1)).toMatch(/local folders/))
    expect(util().runCommand).not.toHaveBeenCalled()
  })

  it('`cd $HOME` asks the shell where that is and goes there', async () => {
    util().runCommand.mockResolvedValue({ stdout: '/home/u\n', stderr: '', code: 0 })
    render(<CommandLine />)
    summon('cd $HOME')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('left', '/home/u'))
    expect(util().runCommand).toHaveBeenCalledWith('cd $HOME && pwd', '/home/u/work', expect.anything())
  })

  it('output opens scrolled to its end and scrolls by keyboard', async () => {
    util().runCommand.mockResolvedValue({ stdout: 'a\nb\nc\n', stderr: '', code: 0, truncated: true })
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => 5000 })
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 200 })
    try {
      render(<CommandLine />)
      summon('seq 3')
      fireEvent.keyDown(input(), { key: 'Enter' })
      const pre = await screen.findByLabelText('Command output text')
      expect(pre.textContent).toMatch(/\[output truncated/)
      expect(screen.queryByText('Failed')).toBeNull() // truncated ≠ failed
      expect(pre.scrollTop).toBe(5000)

      // From anywhere: Shift+PgUp / Shift+PgDn.
      const ev = new KeyboardEvent('keydown', { key: 'PageUp', shiftKey: true, bubbles: true, cancelable: true })
      act(() => void window.dispatchEvent(ev))
      expect(ev.defaultPrevented).toBe(true)
      expect(pre.scrollTop).toBe(5000 - 170)

      // With the drawer focused: plain paging keys, and they do not reach the panel.
      const reached = vi.fn()
      window.addEventListener('keydown', reached)
      pre.focus()
      fireEvent.keyDown(pre, { key: 'Home' })
      expect(pre.scrollTop).toBe(0)
      fireEvent.keyDown(pre, { key: 'End' })
      expect(pre.scrollTop).toBe(5000)
      fireEvent.keyDown(pre, { key: 'PageUp' })
      expect(pre.scrollTop).toBe(5000 - 170)
      expect(reached).not.toHaveBeenCalled()
      window.removeEventListener('keydown', reached)
      fireEvent.keyDown(pre, { key: 'Escape' })
      expect(useCommandLineStore.getState().output).toBeNull()
    } finally {
      delete proto.scrollHeight
      delete proto.clientHeight
    }
  })
})

describe('editor saved a file inside an archive', () => {
  it('names the panels showing that archive (also in a subfolder or a nested archive)', () => {
    seed('left', { pluginId: 'archive', locationId: '/t/plain.zip::sub/' })
    seed('right', { pluginId: 'local-filesystem', locationId: '/t' })
    expect(panelsShowingSavedEntry('archive', '/t/plain.zip::a.txt')).toEqual(['left'])
    expect(panelsShowingSavedEntry('archive', '/t/other.zip::a.txt')).toEqual([])
    expect(panelsShowingSavedEntry('local-filesystem', '/t/a.txt')).toEqual([]) // the watcher's job
    seed('right', { pluginId: 'archive', locationId: 'archive:/t/plain.zip::inner.zip::' })
    expect(panelsShowingSavedEntry('archive', '/t/plain.zip::a.txt')).toEqual(['left', 'right'])
  })
})
