/**
 * UX walkthrough, file-operations lane — what the service REPORTS after an
 * operation (real plugins, real temp dir):
 *  - "Deleted 1 item" after deleting two (off by one);
 *  - "Copied 8 files" after Skip All skipped all eight;
 *  - "All 4 items failed" for 3 selected items;
 *  - pack / unpack announced as "Copied";
 *  - the copied files stayed selected in the source panel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import {
  bindWindowApi,
  createHarness,
  makeEntry,
  resetOperationState,
  runOperation,
  type Harness
} from './helpers/plugin-harness'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { useSettingsStore } from '../renderer/src/stores/settings-store'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import {
  completionMessage,
  executeOperation,
  operationLabels,
  resolveOverwriteAction
} from '../renderer/src/services/file-operation-service'
import { showToast } from '../renderer/src/components/layout/Toast'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))

let h: Harness
let dir: string
const p = (...parts: string[]): string => path.join(dir, ...parts)
const toasts = (): string[] => vi.mocked(showToast).mock.calls.map((c) => String(c[0]))

/** Left panel shows `<tmp>/src` (real listing on refresh) with `ids` selected. */
function selectInLeftPanel(ids: string[]): void {
  vi.mocked(window.api.plugins.readDirectory).mockImplementation((pluginId, locationId) =>
    h.manager.readDirectory(pluginId, locationId)
  )
  usePanelStore.setState((s) => ({
    left: {
      ...s.left,
      tabs: s.left.tabs.map((t) =>
        t.id === s.left.activeTabId
          ? {
              ...t,
              pluginId: 'local-filesystem',
              locationId: p('src'),
              entries: ids.map((id) => makeEntry(id, path.basename(id), false, 1)),
              selectedEntryIds: new Set(ids)
            }
          : t
      )
    }
  }))
}
const leftSelection = (): Set<string> => usePanelStore.getState().getActiveTab('left').selectedEntryIds

beforeEach(async () => {
  h = await createHarness()
  dir = h.tmpDir
  bindWindowApi(h.manager)
  resetOperationState()
  vi.mocked(showToast).mockClear()
  await fs.mkdir(p('src'))
  await fs.mkdir(p('dst'))
})

afterEach(async () => {
  await h.dispose()
})

describe('completion wording', () => {
  it('labels follow what the user asked for', () => {
    expect(operationLabels({ type: 'copy' })).toMatchObject({ doing: 'Copying', done: 'Copied' })
    expect(operationLabels({ type: 'copy', kind: 'pack' })).toMatchObject({ doing: 'Packing', done: 'Packed' })
    expect(operationLabels({ type: 'copy', kind: 'unpack' })).toMatchObject({ doing: 'Unpacking', done: 'Unpacked' })
    expect(operationLabels({ type: 'move' })).toMatchObject({ doing: 'Moving', done: 'Moved' })
    expect(operationLabels({ type: 'delete' })).toMatchObject({ doing: 'Deleting', done: 'Deleted' })
  })

  it('never counts skipped files as done', () => {
    const copy = operationLabels({ type: 'copy' })
    expect(completionMessage(copy, 3, 0)).toBe('Copied 3 files')
    expect(completionMessage(copy, 1, 2)).toBe('Copied 1 file, 2 skipped')
    expect(completionMessage(copy, 0, 8)).toBe('Nothing copied — 8 skipped')
    expect(completionMessage(operationLabels({ type: 'move' }), 2, 0, 'item')).toBe('Moved 2 items')
    expect(completionMessage(operationLabels({ type: 'copy', kind: 'pack' }), 4, 0)).toBe('Packed 4 files')
  })
})

describe('delete', () => {
  it('reports the number of items that were deleted', async () => {
    await fs.writeFile(p('src', 'a.txt'), 'a')
    await fs.writeFile(p('src', 'b.txt'), 'b')
    const opId = useOperationsStore.getState().enqueue({
      type: 'delete',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt'), makeEntry(p('src', 'b.txt'), 'b.txt')],
      sourcePluginId: 'local-filesystem',
      destinationDisplay: '',
      destinationLocationId: '',
      destinationPluginId: 'local-filesystem',
      permanent: true
    })
    await executeOperation(opId)
    expect(await fs.readdir(p('src'))).toEqual([])
    expect(toasts()).toContain('Deleted 2 items')
  })
})

describe('copy', () => {
  it('Skip All on every conflict reports nothing copied, and keeps the old files', async () => {
    useSettingsStore.setState({ confirmOverwrite: true })
    for (const n of ['1.txt', '2.txt', '3.txt']) {
      await fs.writeFile(p('src', n), 'new')
      await fs.writeFile(p('dst', n), 'old')
    }
    const stop = useOperationsStore.subscribe((s) => {
      if (s.operations.some((o) => o.overwritePrompt)) setTimeout(() => resolveOverwriteAction('skip-all'), 0)
    })
    await runOperation({
      type: 'copy',
      sourcePluginId: 'local-filesystem',
      sourceEntries: ['1.txt', '2.txt', '3.txt'].map((n) => makeEntry(p('src', n), n, false, 3)),
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    stop()
    expect(toasts()).toContain('Nothing copied — 3 skipped')
    expect(toasts().some((t) => /^Copied \d/.test(t))).toBe(false)
    for (const n of ['1.txt', '2.txt', '3.txt']) {
      expect(await fs.readFile(p('dst', n), 'utf8')).toBe('old')
    }
  })

  it('clears the source selection after a clean copy, keeps it when something was skipped', async () => {
    await fs.writeFile(p('src', 'a.txt'), 'a')
    await fs.writeFile(p('src', 'b.txt'), 'b')
    const entries = [makeEntry(p('src', 'a.txt'), 'a.txt', false, 1), makeEntry(p('src', 'b.txt'), 'b.txt', false, 1)]
    selectInLeftPanel(entries.map((e) => e.id))

    await runOperation({
      type: 'copy',
      sourcePluginId: 'local-filesystem',
      sourceEntries: entries,
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    expect(toasts()).toContain('Copied 2 files')
    expect(leftSelection().size).toBe(0)

    // Second run: both exist now → Skip All → selection stays for a retry.
    useSettingsStore.setState({ confirmOverwrite: true })
    selectInLeftPanel(entries.map((e) => e.id))
    const stop = useOperationsStore.subscribe((s) => {
      if (s.operations.some((o) => o.overwritePrompt)) setTimeout(() => resolveOverwriteAction('skip-all'), 0)
    })
    await runOperation({
      type: 'copy',
      sourcePluginId: 'local-filesystem',
      sourceEntries: entries,
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    stop()
    expect(leftSelection().size).toBe(2)
  })

  it('counts failures in items the user selected', async () => {
    // Root ignores permissions; on Windows chmod cannot make a folder read-only.
    if (process.getuid?.() === 0 || process.platform === 'win32') return
    await fs.writeFile(p('src', 'a.txt'), 'a')
    await fs.mkdir(p('src', 'd'))
    await fs.writeFile(p('src', 'd', 'x.txt'), 'x')
    await fs.chmod(p('dst'), 0o555)
    try {
      const left = await runOperation({
        type: 'copy',
        sourcePluginId: 'local-filesystem',
        sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 1), makeEntry(p('src', 'd'), 'd', true)],
        destinationPluginId: 'local-filesystem',
        destinationLocationId: p('dst')
      })
      expect(left?.status).toBe('error')
      // 2 selected items → three underlying failures (a.txt, d, d/x.txt).
      expect(left?.failures.length).toBeGreaterThan(2)
      expect(left?.error).toMatch(/^All 2 items failed\./)
      expect(left?.error).not.toMatch(/Error invoking remote method/)
    } finally {
      await fs.chmod(p('dst'), 0o755)
    }
  })

  it('numbers the file in flight from 1', async () => {
    await fs.writeFile(p('src', 'a.txt'), 'a')
    await fs.writeFile(p('src', 'b.txt'), 'b')
    const seen: number[] = []
    const stop = useOperationsStore.subscribe((s) => {
      const n = s.operations[0]?.currentFileNumber
      if (n && seen[seen.length - 1] !== n) seen.push(n)
    })
    await runOperation({
      type: 'copy',
      sourcePluginId: 'local-filesystem',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 1), makeEntry(p('src', 'b.txt'), 'b.txt', false, 1)],
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    stop()
    expect(seen).toEqual([1, 2])
  })
})

describe('pack', () => {
  it('announces "Packed", not "Copied"', async () => {
    await fs.writeFile(p('src', 'a.txt'), 'hello')
    const opId = useOperationsStore.getState().enqueue({
      type: 'copy',
      kind: 'pack',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 5)],
      sourcePluginId: 'local-filesystem',
      destinationDisplay: p('dst', 'a.zip'),
      destinationLocationId: `${p('dst', 'a.zip')}::`,
      destinationPluginId: 'archive'
    })
    await executeOperation(opId)
    expect(useOperationsStore.getState().operations).toEqual([])
    expect(toasts()).toContain('Packed 1 file')
    expect((await fs.stat(p('dst', 'a.zip'))).size).toBeGreaterThan(0)
  })
})
