/**
 * useFileOperations: Pack / Unpack on a non-local panel.
 *  - Unpack builds archive ids that name the plugin the archive lives on.
 *  - Pack onto a remote panel refuses with a clear toast instead of
 *    enqueueing a copy into a bogus local-relative archive path.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useFileOperations } from '../renderer/src/hooks/useFileOperations'
import { usePanelStore, type TabState } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { showToast } from '../renderer/src/components/layout/Toast'
import type { Entry } from '../shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))
// Enqueued operations must stay queued for inspection, not be executed.
vi.mock('../renderer/src/services/file-operation-service', () => ({
  startOperationQueue: () => () => {},
  resolveOverwriteAction: vi.fn()
}))

function fileEntry(id: string, name: string): Entry {
  return {
    id,
    name,
    isContainer: false,
    size: 10,
    modifiedAt: 0,
    mimeType: '',
    iconHint: 'file',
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
            ? { ...t, parentId: 'x', cursorIndex: 0, selectedEntryIds: new Set<string>(), ...patch }
            : t
        )
      }
    } as Partial<ReturnType<typeof usePanelStore.getState>>
  })
}

describe('useFileOperations pack / unpack ids', () => {
  beforeEach(() => {
    vi.mocked(showToast).mockClear()
    useOperationsStore.setState({ operations: [], showDialog: false })
    useAppStore.setState({ activePanel: 'left' })
    vi.mocked(window.api.util.isArchive).mockImplementation(async (p: string) => p.endsWith('.zip'))
  })

  it('unpack from an sftp panel reads the archive through sftp', async () => {
    const zip = fileEntry('user@host:22::/home/u/pack.zip', 'pack.zip')
    setPanel('left', {
      pluginId: 'sftp',
      locationId: 'user@host:22::/home/u',
      entries: [zip],
      selectedEntryIds: new Set([zip.id])
    })
    setPanel('right', { pluginId: 'local-filesystem', locationId: '/home/me/out', entries: [] })

    const { result } = renderHook(() => useFileOperations())
    await act(async () => {
      await result.current.handleUnpack()
    })
    expect(result.current.pendingOp?.type).toBe('unpack')
    act(() => result.current.confirmOperation('/home/me/out'))

    const [op] = useOperationsStore.getState().operations
    expect(op).toMatchObject({
      type: 'copy',
      sourcePluginId: 'archive',
      destinationPluginId: 'local-filesystem',
      destinationLocationId: '/home/me/out'
    })
    expect(op.sourceEntries.map((e) => e.id)).toEqual(['sftp:user@host:22::/home/u/pack.zip::'])
  })

  it('unpack from a local panel keeps the plain path form', async () => {
    const zip = fileEntry('/home/me/pack.zip', 'pack.zip')
    setPanel('left', {
      pluginId: 'local-filesystem',
      locationId: '/home/me',
      entries: [zip],
      selectedEntryIds: new Set([zip.id])
    })
    setPanel('right', { pluginId: 's3', locationId: 'conn::pre/', entries: [] })

    const { result } = renderHook(() => useFileOperations())
    await act(async () => {
      await result.current.handleUnpack()
    })
    act(() => result.current.confirmOperation('conn::pre/'))

    const [op] = useOperationsStore.getState().operations
    expect(op.sourceEntries.map((e) => e.id)).toEqual(['/home/me/pack.zip::'])
    expect(op.destinationPluginId).toBe('s3')
  })

  it('pack onto an sftp panel refuses with a toast and enqueues nothing', () => {
    const doc = fileEntry('/home/me/doc.txt', 'doc.txt')
    setPanel('left', {
      pluginId: 'local-filesystem',
      locationId: '/home/me',
      entries: [doc],
      selectedEntryIds: new Set([doc.id])
    })
    setPanel('right', { pluginId: 'sftp', locationId: 'user@host:22::/home/u', entries: [] })

    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handlePack())
    expect(result.current.pendingOp?.type).toBe('pack')
    act(() => result.current.confirmOperation('user@host:22::/home/u/doc.zip'))

    expect(useOperationsStore.getState().operations).toEqual([])
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(vi.mocked(showToast).mock.calls[0][0]).toMatch(/Cannot create an archive on SFTP/)
    expect(vi.mocked(showToast).mock.calls[0][1]).toMatchObject({ variant: 'error' })
  })

  it('pack onto a local panel enqueues a copy into the new archive', () => {
    const doc = fileEntry('user@host:22::/home/u/doc.txt', 'doc.txt')
    setPanel('left', {
      pluginId: 'sftp',
      locationId: 'user@host:22::/home/u',
      entries: [doc],
      selectedEntryIds: new Set([doc.id])
    })
    setPanel('right', { pluginId: 'local-filesystem', locationId: '/home/me/out', entries: [] })

    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handlePack())
    expect(result.current.pendingOp?.destDir).toBe('/home/me/out/doc.zip')
    act(() => result.current.confirmOperation('/home/me/out/doc.zip'))

    const [op] = useOperationsStore.getState().operations
    expect(op).toMatchObject({
      type: 'copy',
      sourcePluginId: 'sftp',
      destinationPluginId: 'archive',
      destinationLocationId: '/home/me/out/doc.zip::'
    })
    expect(showToast).not.toHaveBeenCalled()
  })
})
