/**
 * UX walkthrough, file-operations lane — useFileOperations.
 *  - Operations offered on the "Filesystems" home page ("Delete 1 item: /").
 *  - F5 with both panels on the same folder ended in "source and destination
 *    are the same" instead of offering a new name.
 *  - A typed destination: bare name rejected, relative path sent to the main
 *    process's working directory, an existing folder treated as a file.
 *  - A rejected input closed the dialog and lost what was typed.
 *  - "Confirm before delete" off skipped the question even where a delete is
 *    permanent (no trash).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useFileOperations } from '../renderer/src/hooks/useFileOperations'
import { usePanelStore, type TabState } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { useSettingsStore } from '../renderer/src/stores/settings-store'
import { showToast } from '../renderer/src/components/layout/Toast'
import type { Entry } from '../shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))
// Enqueued operations must stay queued for inspection, not be executed.
vi.mock('../renderer/src/services/file-operation-service', () => ({
  startOperationQueue: () => () => {},
  resolveOverwriteAction: vi.fn()
}))

function entry(id: string, name: string, isContainer = false): Entry {
  return {
    id,
    name,
    isContainer,
    size: isContainer ? -1 : 10,
    modifiedAt: 0,
    mimeType: '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

function setPanel(panelId: 'left' | 'right', patch: Partial<TabState>): void {
  usePanelStore.setState((s) => {
    const panel = s[panelId]
    return {
      [panelId]: {
        ...panel,
        tabs: panel.tabs.map((t) =>
          t.id === panel.activeTabId
            ? { ...t, parentId: 'x', cursorIndex: 1, selectedEntryIds: new Set<string>(), ...patch }
            : t
        )
      }
    } as Partial<ReturnType<typeof usePanelStore.getState>>
  })
}

const LOCAL = 'local-filesystem'
const aTxt = entry('/work/src/a.txt', 'a.txt')
const bTxt = entry('/work/src/b.txt', 'b.txt')
const folder = entry('/work/src/dir1', 'dir1', true)

function twoPanels(): void {
  setPanel('left', {
    pluginId: LOCAL,
    locationId: '/work/src',
    locationDisplay: '/work/src',
    entries: [aTxt, bTxt, folder]
  })
  setPanel('right', { pluginId: LOCAL, locationId: '/work/dst', locationDisplay: '/work/dst', entries: [] })
}

const ops = (): ReturnType<typeof useOperationsStore.getState>['operations'] => useOperationsStore.getState().operations
const toastTexts = (): string[] => vi.mocked(showToast).mock.calls.map((c) => String(c[0]))

describe('useFileOperations (UX walkthrough fixes)', () => {
  beforeEach(() => {
    vi.mocked(showToast).mockClear()
    useOperationsStore.setState({ operations: [], showDialog: false })
    useAppStore.setState({ activePanel: 'left' })
    useSettingsStore.setState({ confirmDelete: true })
    vi.mocked(window.api.plugins.statEntry).mockReset().mockResolvedValue(null)
    vi.mocked(window.api.util.isArchive).mockResolvedValue(false)
    twoPanels()
  })

  describe('home page ("Filesystems", locationId === null)', () => {
    it.each(['handleCopy', 'handleMove', 'handleDelete', 'handleDeletePermanent', 'handlePack', 'handleCopyInPlace', 'handleUnpack'] as const)(
      '%s does nothing but say why',
      async (handler) => {
        const root = entry('/', '/ (root)', true)
        setPanel('left', { pluginId: LOCAL, locationId: null, locationDisplay: '', parentId: null, cursorIndex: 0, entries: [root] })
        useSettingsStore.setState({ confirmDelete: false })
        const { result } = renderHook(() => useFileOperations())
        await act(async () => {
          await result.current[handler]()
        })
        expect(result.current.pendingOp).toBeNull()
        expect(ops()).toEqual([])
        expect(toastTexts()).toEqual(['Open a folder first'])
      }
    )
  })

  describe('both panels on the same folder', () => {
    beforeEach(() => {
      setPanel('right', { pluginId: LOCAL, locationId: '/work/src/', locationDisplay: '/work/src', entries: [aTxt] })
    })

    it('F5 on one file opens "Copy in place" with a new, editable name', () => {
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleCopy())
      expect(result.current.pendingOp).toMatchObject({
        type: 'copy',
        title: 'Copy in place',
        destDir: '/work/src/a copy.txt'
      })
    })

    it('confirming it copies under the new name; an unchanged name keeps the dialog open', async () => {
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleMove())
      expect(result.current.pendingOp).toMatchObject({ type: 'move', destDir: '/work/src/a.txt' })
      await act(async () => {
        await result.current.confirmOperation('/work/src/a.txt')
      })
      expect(ops()).toEqual([])
      expect(result.current.pendingOp).not.toBeNull()
      expect(toastTexts().join()).toMatch(/same/i)

      await act(async () => {
        await result.current.confirmOperation('/work/src/renamed.txt')
      })
      expect(result.current.pendingOp).toBeNull()
      expect(ops()[0]).toMatchObject({
        type: 'move',
        destinationLocationId: '/work/src',
        destinationFileName: 'renamed.txt'
      })
    })
  })

  it('Shift+F5 is titled "Copy in place"', () => {
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handleCopyInPlace())
    expect(result.current.pendingOp).toMatchObject({ title: 'Copy in place', destDir: '/work/src/a copy.txt' })
  })

  describe('typed destination (single file)', () => {
    const confirm = async (input: string): Promise<ReturnType<typeof useFileOperations>> => {
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleCopy())
      await act(async () => {
        await result.current.confirmOperation(input)
      })
      return result.current
    }

    it('bare name → that name in the target panel folder', async () => {
      await confirm('justname.txt')
      expect(ops()[0]).toMatchObject({
        destinationLocationId: '/work/dst',
        destinationFileName: 'justname.txt',
        destinationPluginId: LOCAL
      })
    })

    it('relative path → resolved against the SOURCE folder (absolute, never cwd-relative)', async () => {
      await confirm('sub/rel.txt')
      expect(ops()[0]).toMatchObject({
        destinationLocationId: '/work/src/sub',
        destinationFileName: 'rel.txt'
      })
    })

    it('~ → the home folder', async () => {
      await confirm('~/keep/')
      expect(ops()[0]).toMatchObject({ destinationLocationId: '/home/test/keep', destinationFileName: 'a.txt' })
    })

    it('an existing folder without a trailing slash means "into that folder"', async () => {
      vi.mocked(window.api.plugins.statEntry).mockImplementation(async (_plugin, id) =>
        id === '/work/dst/sub' ? ({ isDirectory: true, size: 0, modifiedAt: 0 } as never) : null
      )
      await confirm('/work/dst/sub')
      expect(ops()[0]).toMatchObject({ destinationLocationId: '/work/dst/sub', destinationFileName: 'a.txt' })
    })

    it('a path that is not a folder renames on copy; a root-level file keeps "/" as its folder', async () => {
      await confirm('/work/dst/renamed.txt')
      expect(ops()[0]).toMatchObject({ destinationLocationId: '/work/dst', destinationFileName: 'renamed.txt' })
      useOperationsStore.setState({ operations: [] })
      await confirm('/top.txt')
      expect(ops()[0]).toMatchObject({ destinationLocationId: '/', destinationFileName: 'top.txt' })
    })

    it('empty input: toast, nothing enqueued, dialog stays open', async () => {
      const state = await confirm('   ')
      expect(ops()).toEqual([])
      expect(toastTexts()).toContain('Destination path is empty')
      expect(state.pendingOp).not.toBeNull()
    })
  })

  it('several items: the field is a folder; a relative one is next to the sources', async () => {
    setPanel('left', {
      pluginId: LOCAL,
      locationId: '/work/src',
      locationDisplay: '/work/src',
      entries: [aTxt, bTxt, folder],
      selectedEntryIds: new Set([aTxt.id, bTxt.id])
    })
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handleCopy())
    act(() => void result.current.confirmOperation('backup'))
    expect(ops()[0]).toMatchObject({ destinationLocationId: '/work/src/backup', destinationFileName: undefined })
  })

  describe('"Confirm before delete" off', () => {
    beforeEach(() => useSettingsStore.setState({ confirmDelete: false }))

    it('F8 on a local file goes to the trash without asking', () => {
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleDelete())
      expect(result.current.pendingOp).toBeNull()
      expect(ops()[0]).toMatchObject({ type: 'delete' })
      expect(ops()[0].permanent).toBeFalsy()
    })

    it('Shift+F8 still asks', () => {
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleDeletePermanent())
      expect(ops()).toEqual([])
      expect(result.current.pendingOp).toMatchObject({ type: 'delete', permanent: true })
    })

    it('F8 where there is no trash (sftp) still asks — that delete is permanent', () => {
      setPanel('left', {
        pluginId: 'sftp',
        locationId: 'u@h:22::/srv',
        locationDisplay: '/srv',
        entries: [entry('u@h:22::/srv/a.txt', 'a.txt')]
      })
      const { result } = renderHook(() => useFileOperations())
      act(() => result.current.handleDelete())
      expect(ops()).toEqual([])
      expect(result.current.pendingOp).toMatchObject({ type: 'delete' })
    })
  })

  it('pack / unpack are enqueued with their kind (titles and toasts say Pack / Unpack)', async () => {
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handlePack())
    expect(result.current.pendingOp).toMatchObject({ type: 'pack', destDir: '/work/dst/a.zip' })
    act(() => void result.current.confirmOperation('/work/dst/a.zip'))
    expect(ops()[0]).toMatchObject({ type: 'copy', kind: 'pack', destinationPluginId: 'archive' })

    useOperationsStore.setState({ operations: [] })
    vi.mocked(window.api.util.isArchive).mockResolvedValue(true)
    await act(async () => {
      await result.current.handleUnpack()
    })
    act(() => void result.current.confirmOperation('/work/dst'))
    expect(ops()[0]).toMatchObject({ type: 'copy', kind: 'unpack', sourcePluginId: 'archive' })
  })
})
