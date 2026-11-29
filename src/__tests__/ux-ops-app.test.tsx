/**
 * UX walkthrough, file-operations lane — App-level handlers.
 *  - F7: the cursor stayed where it was instead of moving to the new folder,
 *    and every failure (existing name, read-only folder, "..", archive that
 *    cannot create folders) closed the dialog without a word.
 *  - The welcome toast appeared on every launch: `firstRunHintShown` was read
 *    before the settings file had been loaded.
 *  - Quit asks only while file operations are running.
 *  - F7 / Ctrl+M on the "Filesystems" home page.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import React from 'react'
import App from '../renderer/src/App'
import { dispatchCommand } from '../renderer/src/commands/registry'
import { usePanelStore, parentOffset, type TabState } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { useSettingsStore } from '../renderer/src/stores/settings-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { showToast } from '../renderer/src/components/layout/Toast'
import type { Entry } from '../shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({
  showToast: vi.fn(),
  ToastContainer: () => null
}))

const api = window.api
const LOCAL = 'local-filesystem'

function entry(id: string, name: string, isContainer = false): Entry {
  return {
    id,
    name,
    isContainer,
    size: isContainer ? -1 : 1,
    modifiedAt: 0,
    mimeType: '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

/** What is "on disk" in /work — readDirectory answers from this. */
let disk: Entry[]

function setLeft(patch: Partial<TabState>): void {
  usePanelStore.setState((s) => ({
    left: {
      ...s.left,
      tabs: s.left.tabs.map((t) => (t.id === s.left.activeTabId ? { ...t, ...patch } : t))
    }
  }))
}

const toasts = (): string[] => vi.mocked(showToast).mock.calls.map((c) => String(c[0]))
const cursorName = (): string | undefined => {
  const tab = usePanelStore.getState().getActiveTab('left')
  return tab.entries[tab.cursorIndex - parentOffset(tab)]?.name
}
const mkdirInput = (): HTMLInputElement | null =>
  document.querySelector('input[placeholder="Directory name"]') as HTMLInputElement | null

async function mountApp(): Promise<void> {
  await act(async () => {
    render(React.createElement(App))
  })
  // Let boot effects (settings, layout restore, panel loads) settle, then
  // put the left panel where the test wants it.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  useAppStore.setState({ activePanel: 'left' })
  setLeft({
    pluginId: LOCAL,
    locationId: '/work',
    locationDisplay: '/work',
    parentId: '/',
    entries: disk,
    cursorIndex: 2,
    selectedEntryIds: new Set<string>(),
    filter: ''
  } as Partial<TabState>)
}

async function typeMkdir(name: string): Promise<void> {
  act(() => {
    dispatchCommand('mkdir')
  })
  const input = mkdirInput()
  expect(input).toBeTruthy()
  fireEvent.change(input as HTMLInputElement, { target: { value: name } })
  await act(async () => {
    fireEvent.keyDown(input as HTMLInputElement, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 0))
  })
}

beforeEach(() => {
  vi.mocked(showToast).mockClear()
  useOperationsStore.setState({ operations: [], showDialog: false })
  useOverlayStore.getState().clear()
  disk = [entry('/work/dir1', 'dir1', true), entry('/work/a.txt', 'a.txt'), entry('/work/b.txt', 'b.txt')]
  vi.mocked(api.store.get).mockResolvedValue(null)
  vi.mocked(api.plugins.readDirectory).mockImplementation(async (_plugin, loc) => ({
    entries: loc === '/work' ? disk : [],
    location: loc ?? '',
    parentId: loc === '/work' ? '/' : null,
    extraColumns: []
  }) as never)
  vi.mocked(api.plugins.statEntry).mockImplementation(async (_plugin, id) => {
    const hit = disk.find((e) => e.id === id)
    return hit ? ({ isDirectory: hit.isContainer, size: 1, modifiedAt: 0 } as never) : null
  })
  vi.mocked(api.plugins.executeOperation).mockReset().mockImplementation(async (_plugin, op) => {
    if (op.op === 'createDirectory') {
      disk = [...disk, entry(`/work/${op.name.split('/')[0]}`, op.name.split('/')[0], true)]
    }
    return { success: true }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('F7 MkDir', () => {
  it('puts the cursor on the new folder and closes the dialog', async () => {
    await mountApp()
    expect(cursorName()).toBe('a.txt')
    await typeMkdir('newdir')
    await waitFor(() => expect(cursorName()).toBe('newdir'))
    expect(mkdirInput()).toBeNull()
    expect(api.plugins.executeOperation).toHaveBeenCalledWith(
      LOCAL,
      expect.objectContaining({ op: 'createDirectory', parentLocationId: '/work', name: 'newdir' })
    )
  })

  it('an existing folder gets the cursor and a message instead of a silent no-op', async () => {
    await mountApp()
    await typeMkdir('dir1')
    await waitFor(() => expect(cursorName()).toBe('dir1'))
    expect(toasts().join('|')).toMatch(/dir1.*already exists/)
    expect(api.plugins.executeOperation).not.toHaveBeenCalled()
  })

  it('a file of that name is an error; the dialog stays open', async () => {
    await mountApp()
    await typeMkdir('a.txt')
    expect(toasts().join('|')).toMatch(/file named "a\.txt" already exists/i)
    expect(mkdirInput()).toBeTruthy()
    expect(api.plugins.executeOperation).not.toHaveBeenCalled()
  })

  it('".." is refused with a message', async () => {
    await mountApp()
    await typeMkdir('..')
    expect(toasts().join('|')).toMatch(/not a valid folder name/)
    expect(api.plugins.executeOperation).not.toHaveBeenCalled()
    expect(mkdirInput()).toBeTruthy()
  })

  it('a plugin refusal ({success:false}) is shown in plain words', async () => {
    vi.mocked(api.plugins.executeOperation).mockResolvedValue({
      success: false,
      errors: [{ entryId: '', message: "Error: EACCES: permission denied, mkdir '/work/nope'" }]
    })
    await mountApp()
    await typeMkdir('nope')
    const text = toasts().join('|')
    expect(text).toMatch(/Could not create "nope"/)
    expect(text).toMatch(/Permission denied/)
    expect(text).not.toMatch(/Error:|EACCES/)
    expect(mkdirInput()).toBeTruthy()
  })

  it('a rejected IPC call never shows "Error invoking remote method"', async () => {
    vi.mocked(api.plugins.executeOperation).mockRejectedValue(
      new Error("Error invoking remote method 'plugins:executeOperation': Error: Archives of this type cannot hold new folders")
    )
    await mountApp()
    await typeMkdir('inside-archive')
    const text = toasts().join('|')
    expect(text).toMatch(/Could not create "inside-archive": Archives of this type cannot hold new folders/)
    expect(text).not.toMatch(/remote method/)
  })

  it('is not offered on the Filesystems home page (nor is Multi-Rename)', async () => {
    await mountApp()
    setLeft({ locationId: null, parentId: null, entries: [entry('/', '/ (root)', true)], cursorIndex: 0 } as Partial<TabState>)
    act(() => {
      dispatchCommand('mkdir')
      dispatchCommand('multiRename')
    })
    expect(mkdirInput()).toBeNull()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(toasts()).toEqual(['Open a folder first', 'Open a folder first'])
  })
})

describe('welcome hint', () => {
  it('is not shown when the saved settings say it already was', async () => {
    vi.useFakeTimers()
    let release: (v: unknown) => void = () => {}
    vi.mocked(api.store.get).mockImplementation((key: string) =>
      key === 'settings' ? new Promise((r) => { release = r }) : Promise.resolve(null)
    )
    useSettingsStore.setState({ firstRunHintShown: false })
    await act(async () => {
      render(React.createElement(App))
    })
    // The settings file arrives late — after the old code's 1.5 s timer.
    await act(async () => {
      vi.advanceTimersByTime(3000)
    })
    await act(async () => {
      release({ firstRunHintShown: true })
      await Promise.resolve()
      await Promise.resolve()
      vi.advanceTimersByTime(5000)
    })
    expect(toasts().some((t) => t.startsWith('Welcome'))).toBe(false)
  })

  it('is shown once on a real first run', async () => {
    vi.useFakeTimers()
    useSettingsStore.setState({ firstRunHintShown: false })
    await act(async () => {
      render(React.createElement(App))
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      vi.advanceTimersByTime(2000)
    })
    expect(toasts().filter((t) => t.startsWith('Welcome'))).toHaveLength(1)
    expect(useSettingsStore.getState().firstRunHintShown).toBe(true)
  })
})

describe('quit command', () => {
  it('closes at once when idle, asks while an operation is running', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    await mountApp()
    act(() => {
      dispatchCommand('quit')
    })
    expect(close).toHaveBeenCalledTimes(1)

    act(() => {
      const id = useOperationsStore.getState().enqueue({
        type: 'copy',
        sourceEntries: [entry('/work/a.txt', 'a.txt')],
        sourcePluginId: LOCAL,
        destinationDisplay: '/dst',
        destinationLocationId: '/dst',
        destinationPluginId: LOCAL
      })
      useOperationsStore.getState().updateOperation(id, { status: 'running' })
      useOperationsStore.getState().setShowDialog(false)
    })
    act(() => {
      dispatchCommand('quit')
    })
    expect(close).toHaveBeenCalledTimes(1)
    const quitAnyway = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Quit anyway')
    expect(quitAnyway).toBeTruthy()
    fireEvent.click(quitAnyway as HTMLElement)
    expect(close).toHaveBeenCalledTimes(2)
    close.mockRestore()
  })
})

describe('quick view command', () => {
  it('toggles the viewer in the OPPOSITE panel (app-store action), not the active one', async () => {
    await mountApp()
    const toggle = vi.fn()
    const setViewMode = vi.fn()
    useAppStore.setState({ toggleQuickView: toggle, setViewMode } as never)
    act(() => {
      dispatchCommand('viewQuickview')
    })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(setViewMode).not.toHaveBeenCalled()
  })
})

describe('search "go to file"', () => {
  it('opens the folder of the chosen result with the cursor on the file', async () => {
    await mountApp()
    vi.mocked(api.util.searchFiles).mockResolvedValue([
      { path: '/work/b.txt', name: 'b.txt', size: 1, modifiedAt: 0, isDirectory: false }
    ] as never)
    const navigate = vi.fn().mockResolvedValue(undefined)
    const setCursorToName = vi.fn()
    usePanelStore.setState({ navigate, setCursorToName } as never)

    // The dialog's contract today: onNavigateTo(path). Drive the App handler
    // through the dialog's own "go to" on a result row.
    act(() => {
      dispatchCommand('search')
    })
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).toBeTruthy()
    const pattern = dialog.querySelector('input') as HTMLInputElement
    await act(async () => {
      fireEvent.keyDown(pattern, { key: 'Enter' })
      await new Promise((r) => setTimeout(r, 0))
    })
    const row = Array.from(dialog.querySelectorAll('tbody tr')).find((el) =>
      el.textContent?.includes('b.txt')
    ) as HTMLElement | undefined
    expect(row).toBeTruthy()
    // A single click only selects the row; double-click (or Enter) goes there.
    await act(async () => {
      fireEvent.doubleClick(row as HTMLElement)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(navigate).toHaveBeenCalled()
    expect(navigate.mock.calls[0][1]).toBe('/work')
    expect(setCursorToName).toHaveBeenCalledWith(expect.anything(), 'b.txt')
  })
})

