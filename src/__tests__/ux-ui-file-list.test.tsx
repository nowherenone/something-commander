/**
 * UX walkthrough regressions for the file list: windowed rendering, the
 * right-click target rule, drops on "..", dotfile columns, e2e row hooks.
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import { FileList } from '../renderer/src/components/panels/FileList'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useDragStore } from '../renderer/src/stores/drag-store'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { useSettingsStore } from '../renderer/src/stores/settings-store'
import { registerCommands, _resetCommandRegistry } from '../renderer/src/commands/registry'
import { resolveRowDropTarget } from '../renderer/src/utils/drop-classify'
import {
  computeWindow,
  scrollTopForIndex,
  splitNameForList,
  FALLBACK_VIEWPORT,
  LIST_OVERSCAN
} from '../renderer/src/utils/list-window'
import { PARENT_ENTRY } from '../renderer/src/utils/display-entries'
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

const many = (n: number): Entry[] => Array.from({ length: n }, (_, i) => entry(`/big/file_${i}.log`))

function renderList(
  entries: Entry[],
  props: Partial<React.ComponentProps<typeof FileList>> = {}
): ReturnType<typeof render> & { rerenderWith: (p: Partial<React.ComponentProps<typeof FileList>>) => void } {
  const base: React.ComponentProps<typeof FileList> = {
    panelId: 'left',
    pluginId: 'local-filesystem',
    entries,
    cursorIndex: 0,
    selectedIds: new Set(),
    calculatingIds: new Set(),
    errorFolderIds: new Set(),
    isActive: true,
    onCursorChange: vi.fn(),
    onSelect: vi.fn(),
    onActivate: vi.fn(),
    ...props
  }
  const r = render(<FileList {...base} />)
  return Object.assign(r, {
    rerenderWith: (p: Partial<React.ComponentProps<typeof FileList>>) =>
      r.rerender(<FileList {...base} {...p} />)
  })
}

const rowNames = (c: HTMLElement): string[] =>
  Array.from(c.querySelectorAll('[role="row"]')).map((r) => r.getAttribute('data-entry-name') || '')

/** Put a listing into the left panel's active tab (what the store-driven handlers read). */
function seedTab(panelId: 'left' | 'right', entries: Entry[], extra: Record<string, unknown> = {}): void {
  usePanelStore.setState((s) => {
    const panel = s[panelId]
    return {
      [panelId]: {
        ...panel,
        tabs: panel.tabs.map((t) =>
          t.id === panel.activeTabId
            ? {
                ...t,
                pluginId: 'local-filesystem',
                locationId: '/work/dir',
                locationDisplay: '/work/dir',
                parentId: '/work',
                entries,
                selectedEntryIds: new Set<string>(),
                cursorIndex: 0,
                ...extra
              }
            : t
        )
      }
    } as never
  })
}

beforeEach(() => {
  useSettingsStore.setState({ rowHeight: 24 })
  useDragStore.getState().endDrag()
  useDragStore.getState().setDropHandler(null)
  useAppStore.setState({ activePanel: 'left' })
  _resetCommandRegistry()
  ;(window.api.util as Record<string, unknown>).showContextMenu = vi.fn().mockResolvedValue(null)
  ;(window.api.util as Record<string, unknown>).getPathForFile = vi.fn().mockReturnValue('')
})

describe('windowing math', () => {
  it('renders a bounded window around the scroll position', () => {
    const w = computeWindow(5000, 24, 0, 480)
    expect(w.start).toBe(0)
    expect(w.end).toBeLessThanOrEqual(Math.ceil(480 / 24) + 1 + LIST_OVERSCAN)
    const mid = computeWindow(5000, 24, 24 * 2000, 480)
    expect(mid.start).toBe(2000 - LIST_OVERSCAN)
    expect(mid.end - mid.start).toBeLessThanOrEqual(Math.ceil(480 / 24) + 1 + 2 * LIST_OVERSCAN)
  })

  it('never windows past the end, and survives empty / zero sizes', () => {
    expect(computeWindow(10, 24, 99999, 480)).toEqual({ start: 0, end: 10 })
    expect(computeWindow(0, 24, 0, 480)).toEqual({ start: 0, end: 0 })
    expect(computeWindow(100, 0, 0, 480)).toEqual({ start: 0, end: 0 })
    // Unmeasured viewport falls back instead of rendering nothing.
    expect(computeWindow(5000, 24, 0, 0).end).toBeGreaterThan(FALLBACK_VIEWPORT / 24)
  })

  it('scrolls the least distance that makes a row fully visible', () => {
    expect(scrollTopForIndex(5, 24, 0, 480)).toBe(0) // already visible
    expect(scrollTopForIndex(20, 24, 0, 480)).toBe(24) // just below → align to bottom
    expect(scrollTopForIndex(3, 24, 240, 480)).toBe(72) // above → align to top
    expect(scrollTopForIndex(4000, 24, 0, 480)).toBe(4001 * 24 - 480)
  })
})

describe('FileList virtualization', () => {
  it('mounts a bounded number of rows for 5000 entries', () => {
    const { container } = renderList(many(5000))
    const rows = container.querySelectorAll('[role="row"]')
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.length).toBeLessThan(120)
    // The spacer still gives the scrollbar the full listing height.
    const grid = container.querySelector('[data-file-list="left"]') as HTMLElement
    expect(grid.getAttribute('aria-rowcount')).toBe('5000')
    expect((grid.querySelector('[role="presentation"]') as HTMLElement).style.height).toBe(`${5000 * 24}px`)
  })

  it('renders the cursor row when the cursor jumps to index 4000 (End / PgDn / restore)', () => {
    const list = many(5000)
    const r = renderList(list)
    expect(rowNames(r.container)).not.toContain('file_4000.log')
    r.rerenderWith({ cursorIndex: 4000 })
    const names = rowNames(r.container)
    expect(names).toContain('file_4000.log')
    expect(names).not.toContain('file_0.log')
    expect(names.length).toBeLessThan(120)
    const cursorRow = r.container.querySelector('[data-cursor="true"]')
    expect(cursorRow?.getAttribute('data-entry-name')).toBe('file_4000.log')
  })

  it('mounts with the cursor already mid-list in view (navigation landing / refresh)', () => {
    const { container } = renderList(many(5000), { cursorIndex: 3210 })
    expect(rowNames(container)).toContain('file_3210.log')
  })

  it('follows wheel scrolling', () => {
    const { container } = renderList(many(5000))
    const grid = container.querySelector('[data-file-list="left"]') as HTMLElement
    Object.defineProperty(grid, 'scrollTop', { value: 24 * 1000, configurable: true })
    fireEvent.scroll(grid)
    const names = rowNames(container)
    expect(names).toContain('file_1000.log')
    expect(names).not.toContain('file_0.log')
  })

  it('keeps the row being renamed mounted when it is scrolled out of the window', () => {
    const list = many(5000)
    const { container } = renderList(list, { renamingId: list[2].id })
    const grid = container.querySelector('[data-file-list="left"]') as HTMLElement
    Object.defineProperty(grid, 'scrollTop', { value: 24 * 3000, configurable: true })
    fireEvent.scroll(grid)
    expect(rowNames(container)).toContain('file_2.log')
    expect(container.querySelector('.inline-rename-input')).not.toBeNull()
  })

  it('shift-click selects a range that spans rows which are not mounted', () => {
    const list = many(5000)
    seedTab('left', list)
    const onCursorChange = vi.fn()
    const r = renderList(list, { onCursorChange })
    fireEvent.click(r.container.querySelector('[data-entry-name="file_3.log"]')!)
    r.rerenderWith({ cursorIndex: 4000, onCursorChange })
    fireEvent.click(r.container.querySelector('[data-entry-name="file_4000.log"]')!, { shiftKey: true })
    const selected = usePanelStore.getState().getActiveTab('left').selectedEntryIds
    expect(selected.size).toBe(4000 - 3 + 1)
    expect(selected.has(list[2000].id)).toBe(true)
  })

  it('exposes e2e hooks on rows, with ".." for the parent row', () => {
    const list = [PARENT_ENTRY, entry('/d/a.txt'), entry('/d/b.txt')]
    const { container } = renderList(list, { cursorIndex: 1, selectedIds: new Set(['/d/b.txt']) })
    const rows = Array.from(container.querySelectorAll('[role="row"]'))
    expect(rows.map((r) => r.getAttribute('data-entry-name'))).toEqual(['..', 'a.txt', 'b.txt'])
    expect(rows.map((r) => r.getAttribute('data-cursor'))).toEqual(['false', 'true', 'false'])
    expect(rows.map((r) => r.getAttribute('data-selected'))).toEqual(['false', 'false', 'true'])
  })
})

describe('Name / Ext columns', () => {
  it('a leading-dot name with no other dot has no extension', () => {
    expect(splitNameForList({ name: '.bashrc' })).toEqual({ name: '.bashrc', ext: '' })
    expect(splitNameForList({ name: '.dotfile', meta: { extension: 'dotfile' } })).toEqual({
      name: '.dotfile',
      ext: ''
    })
    expect(splitNameForList({ name: '.config.json' })).toEqual({ name: '.config', ext: 'json' })
    expect(splitNameForList({ name: 'a.tar.gz' })).toEqual({ name: 'a.tar', ext: 'gz' })
    expect(splitNameForList({ name: 'README' })).toEqual({ name: 'README', ext: '' })
    expect(splitNameForList({ name: 'dir.d', isContainer: true })).toEqual({ name: 'dir.d', ext: '' })
  })

  it('renders the dotfile name once', () => {
    const { container } = renderList([entry('/d/.dotfile')])
    const row = container.querySelector('[role="row"]') as HTMLElement
    expect(row.textContent?.match(/dotfile/g)?.length).toBe(1)
  })
})

describe('right-click target rule', () => {
  const a = entry('/work/dir/a.txt')
  const b = entry('/work/dir/b.txt')
  const c = entry('/work/dir/c.txt')

  it('activates the clicked panel and moves the cursor to the clicked row', async () => {
    seedTab('right', [a, b, c])
    useAppStore.setState({ activePanel: 'left' })
    const onCursorChange = vi.fn()
    const { container } = renderList([a, b, c], { panelId: 'right', isActive: false, onCursorChange })
    await act(async () => {
      fireEvent.contextMenu(container.querySelector('[data-entry-name="c.txt"]')!)
    })
    expect(useAppStore.getState().activePanel).toBe('right')
    expect(onCursorChange).toHaveBeenCalledWith(2)
  })

  it('clears the selection when the clicked row is not part of it', async () => {
    seedTab('left', [a, b, c], { selectedEntryIds: new Set([a.id, b.id]) })
    const { container } = renderList([a, b, c], { selectedIds: new Set([a.id, b.id]) })
    await act(async () => {
      fireEvent.contextMenu(container.querySelector('[data-entry-name="c.txt"]')!)
    })
    expect(usePanelStore.getState().getActiveTab('left').selectedEntryIds.size).toBe(0)
  })

  it('keeps the selection when the clicked row is selected, and Delete goes to the command', async () => {
    seedTab('left', [a, b, c], { selectedEntryIds: new Set([a.id, b.id]) })
    const del = vi.fn()
    registerCommands({ delete: del })
    ;(window.api.util.showContextMenu as ReturnType<typeof vi.fn>).mockResolvedValue('delete')
    const { container } = renderList([a, b, c], { selectedIds: new Set([a.id, b.id]) })
    await act(async () => {
      fireEvent.contextMenu(container.querySelector('[data-entry-name="b.txt"]')!)
    })
    expect(usePanelStore.getState().getActiveTab('left').selectedEntryIds).toEqual(new Set([a.id, b.id]))
    expect(del).toHaveBeenCalledTimes(1)
  })

  it('offers no file actions on the ".." row', async () => {
    seedTab('left', [a])
    const { container } = renderList([PARENT_ENTRY, a])
    await act(async () => {
      fireEvent.contextMenu(container.querySelector('[data-entry-name=".."]')!)
    })
    expect(window.api.util.showContextMenu).not.toHaveBeenCalled()
  })
})

describe('drops on rows', () => {
  const tab = { parentId: '/work', locationDisplay: '/work/dir' }

  it('".." resolves to the real parent folder, never a literal ".." path', () => {
    expect(resolveRowDropTarget(PARENT_ENTRY, tab)).toEqual({ ok: true, locationId: '/work', display: '/work' })
    expect(resolveRowDropTarget(PARENT_ENTRY, { parentId: '/', locationDisplay: '/etc' })).toEqual({
      ok: true,
      locationId: '/',
      display: '/'
    })
    expect(
      resolveRowDropTarget(PARENT_ENTRY, { parentId: 'C:\\', locationDisplay: 'C:\\Users' })
    ).toEqual({ ok: true, locationId: 'C:\\', display: 'C:\\' })
  })

  it('".." is refused where there is no parent (drives page, archive root)', () => {
    const r = resolveRowDropTarget(PARENT_ENTRY, { parentId: null, locationDisplay: 'a.zip' })
    expect(r.ok).toBe(false)
  })

  it('folder rows are destinations, file rows are not', () => {
    expect(resolveRowDropTarget(entry('/work/dir/sub', true), tab)).toEqual({
      ok: true,
      locationId: '/work/dir/sub',
      display: '/work/dir/sub'
    })
    expect(resolveRowDropTarget(entry('/work/dir/a.txt'), tab).ok).toBe(false)
  })

  const dragged = entry('/other/x.txt')
  const startInternalDrag = (): void =>
    useDragStore.getState().startDrag('right', [dragged], 'local-filesystem', '/other')
  const dropOn = (el: Element): void => {
    fireEvent.drop(el, { dataTransfer: { files: [], types: [] } })
  }

  it('a drop on ".." is sent to the parent folder through the confirmation seam', () => {
    seedTab('left', [entry('/work/dir/a.txt')])
    const handler = vi.fn().mockReturnValue(true)
    useDragStore.getState().setDropHandler(handler)
    const enqueue = vi.spyOn(useOperationsStore.getState(), 'enqueue')
    const { container } = renderList([PARENT_ENTRY, entry('/work/dir/a.txt')])
    startInternalDrag()
    dropOn(container.querySelector('[data-entry-name=".."]')!)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler.mock.calls[0][0]).toMatchObject({
      type: 'move',
      destinationLocationId: '/work',
      destinationDisplay: '/work',
      sourceEntries: [dragged]
    })
    // The handler took it over (it will confirm first): nothing queued yet.
    expect(enqueue).not.toHaveBeenCalled()
    enqueue.mockRestore()
  })

  it('a drop on a file row lands in the listed folder, not "inside" the file', () => {
    seedTab('left', [entry('/work/dir/a.txt')])
    const handler = vi.fn().mockReturnValue(true)
    useDragStore.getState().setDropHandler(handler)
    const { container } = renderList([PARENT_ENTRY, entry('/work/dir/a.txt')])
    startInternalDrag()
    dropOn(container.querySelector('[data-entry-name="a.txt"]')!)
    expect(handler.mock.calls[0][0]).toMatchObject({ destinationLocationId: '/work/dir' })
  })

  it('entering a row or the list accepts a native drag (crossing elements sends only dragenter)', () => {
    seedTab('left', [entry('/work/dir/sub', true)])
    const { container } = renderList([PARENT_ENTRY, entry('/work/dir/sub', true)])
    useDragStore.getState().startDrag('left', [entry('/work/dir/a.txt')], 'local-filesystem', '/work/dir')
    for (const target of ['[data-entry-name="sub"]', '[data-entry-name=".."]', '[data-file-list]']) {
      const dataTransfer = { files: [], types: ['Files'], effectAllowed: 'copyLink', dropEffect: 'none' }
      // fireEvent returns false when the handler called preventDefault().
      expect(fireEvent.dragEnter(container.querySelector(target)!, { dataTransfer })).toBe(false)
      expect(dataTransfer.dropEffect).toBe('copy')
    }
    // Back over its own folder's background: no promise of a move.
    expect(useDragStore.getState().dropTargetPanelId).toBeNull()
  })

  it('".." with no parent refuses the drop cleanly', () => {
    seedTab('left', [entry('/work/dir/a.txt')], { parentId: null })
    const handler = vi.fn().mockReturnValue(true)
    useDragStore.getState().setDropHandler(handler)
    const { container } = renderList([PARENT_ENTRY, entry('/work/dir/a.txt')])
    startInternalDrag()
    dropOn(container.querySelector('[data-entry-name=".."]')!)
    expect(handler).not.toHaveBeenCalled()
    expect(useDragStore.getState().isDragging).toBe(false)
  })

  it('without a registered handler the drop is queued directly', () => {
    seedTab('left', [entry('/work/dir/sub', true)])
    const enqueue = vi.spyOn(useOperationsStore.getState(), 'enqueue').mockImplementation(() => '' as never)
    const { container } = renderList([PARENT_ENTRY, entry('/work/dir/sub', true)])
    startInternalDrag()
    dropOn(container.querySelector('[data-entry-name="sub"]')!)
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue.mock.calls[0][0]).toMatchObject({ destinationLocationId: '/work/dir/sub' })
    enqueue.mockRestore()
  })
})
