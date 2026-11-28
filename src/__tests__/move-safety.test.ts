/**
 * A move must never destroy data it did not move:
 *  - source folders survive when any file under them was skipped or failed
 *  - folder cleanup is non-recursive (`onlyIfEmpty`)
 *  - overwriting keeps the original until the new bytes are fully written
 *  - F8 goes to the trash on local disks; Shift+Delete and remote plugins erase
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs/promises'
import { Readable } from 'stream'
import { useOperationsStore, type FileItem } from '../renderer/src/stores/operations-store'
import {
  executeOperation,
  isInsideDir,
  movableSourceDirs
} from '../renderer/src/services/file-operation-service'
import { LocalFilesystemPlugin } from '../main/plugins/local-filesystem'
import type { Entry } from '../shared/types/entry'

function entry(id: string, name: string, isContainer = false): Entry {
  return {
    id,
    name,
    isContainer,
    size: isContainer ? -1 : 10,
    modifiedAt: 1000,
    mimeType: '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

const dir = (p: string, d: string, rel: string): FileItem => ({
  sourcePath: p,
  destPath: d,
  size: 0,
  isDirectory: true,
  relativePath: rel
})
const file = (p: string, d: string, rel: string): FileItem => ({
  sourcePath: p,
  destPath: d,
  size: 10,
  isDirectory: false,
  relativePath: rel
})

describe('isInsideDir', () => {
  it('matches children across separator styles, not name prefixes', () => {
    expect(isInsideDir('/a/b/c.txt', '/a/b')).toBe(true)
    expect(isInsideDir('/a/bc/c.txt', '/a/b')).toBe(false)
    expect(isInsideDir('/a/b', '/a/b')).toBe(false)
    expect(isInsideDir('C:\\a\\b\\c.txt', 'C:\\a\\b')).toBe(true)
    expect(isInsideDir('/x/z.zip::dir/f.txt', '/x/z.zip::dir')).toBe(true)
    expect(isInsideDir('/x/z.zip::f.txt', '/x/z.zip::')).toBe(true)
  })
})

describe('movableSourceDirs', () => {
  const list = [
    dir('/s/top', '/d/top', 'top'),
    file('/s/top/a.txt', '/d/top/a.txt', 'top/a.txt'),
    dir('/s/top/sub', '/d/top/sub', 'top/sub'),
    file('/s/top/sub/b.txt', '/d/top/sub/b.txt', 'top/sub/b.txt'),
    dir('/s/top/other', '/d/top/other', 'top/other'),
    file('/s/top/other/c.txt', '/d/top/other/c.txt', 'top/other/c.txt')
  ]

  it('returns every folder, deepest first, when all files moved', () => {
    const moved = new Set(['/s/top/a.txt', '/s/top/sub/b.txt', '/s/top/other/c.txt'])
    expect(movableSourceDirs(list, moved).map((d) => d.sourcePath)).toEqual([
      '/s/top/other',
      '/s/top/sub',
      '/s/top'
    ])
  })

  it('keeps a folder and all its ancestors when one file stayed behind', () => {
    const moved = new Set(['/s/top/a.txt', '/s/top/other/c.txt'])
    expect(movableSourceDirs(list, moved).map((d) => d.sourcePath)).toEqual(['/s/top/other'])
  })
})

describe('cross-plugin move with a failed file', () => {
  const fileList = [
    dir('conn::/src/top', '/dest/top', 'top'),
    file('conn::/src/top/ok.txt', '/dest/top/ok.txt', 'top/ok.txt'),
    file('conn::/src/top/bad.txt', '/dest/top/bad.txt', 'top/bad.txt')
  ]

  beforeEach(() => {
    useOperationsStore.setState({ operations: [], showDialog: false })
    vi.clearAllMocks()
    vi.mocked(window.api.plugins.exists).mockResolvedValue(false)
    vi.mocked(window.api.plugins.statEntry).mockResolvedValue(null)
    vi.mocked(window.api.plugins.executeOperation).mockResolvedValue({ success: true })
    vi.mocked(window.api.util.enumerateFiles).mockResolvedValue(fileList.map((f) => ({ ...f })))
  })

  function deletedIds(): string[] {
    return vi
      .mocked(window.api.plugins.executeOperation)
      .mock.calls.filter(([, req]) => (req as { op: string }).op === 'delete')
      .flatMap(([, req]) => (req as { entries: Entry[] }).entries.map((e) => e.id))
  }

  async function runMove(): Promise<void> {
    const opId = useOperationsStore.getState().enqueue({
      type: 'move',
      sourceEntries: [entry('conn::/src/top', 'top', true)],
      sourcePluginId: 'sftp',
      destinationDisplay: '/dest',
      destinationLocationId: '/dest',
      destinationPluginId: 'local-filesystem'
    })
    await executeOperation(opId)
  }

  it('does not delete the source folder holding the file that failed to copy', async () => {
    vi.mocked(window.api.util.streamCopyFile).mockImplementation(
      async (_sp: string, sourcePath: string) =>
        sourcePath.endsWith('bad.txt')
          ? { success: false, bytesWritten: 0, error: 'EIO' }
          : { success: true, bytesWritten: 10 }
    )
    await runMove()
    expect(deletedIds()).toEqual(['conn::/src/top/ok.txt'])
  })

  it('removes the folder, non-recursively, once everything moved', async () => {
    vi.mocked(window.api.util.streamCopyFile).mockResolvedValue({ success: true, bytesWritten: 10 })
    await runMove()
    expect(deletedIds()).toEqual([
      'conn::/src/top/ok.txt',
      'conn::/src/top/bad.txt',
      'conn::/src/top'
    ])
    const dirDelete = vi
      .mocked(window.api.plugins.executeOperation)
      .mock.calls.map(([, req]) => req as { op: string; onlyIfEmpty?: boolean; entries?: Entry[] })
      .find((req) => req.op === 'delete' && req.entries?.[0].id === 'conn::/src/top')
    expect(dirDelete?.onlyIfEmpty).toBe(true)
  })

  it('keeps the folder when the source file could not be removed after copying', async () => {
    vi.mocked(window.api.util.streamCopyFile).mockResolvedValue({ success: true, bytesWritten: 10 })
    vi.mocked(window.api.plugins.executeOperation).mockImplementation(async (_p, req) => {
      const r = req as { op: string; entries?: Entry[] }
      if (r.op === 'delete' && r.entries?.[0].id.endsWith('bad.txt')) return { success: false }
      return { success: true }
    })
    await runMove()
    expect(deletedIds()).not.toContain('conn::/src/top')
  })
})

describe('local same-volume move onto an existing folder', () => {
  beforeEach(() => {
    useOperationsStore.setState({ operations: [], showDialog: false })
    vi.clearAllMocks()
    vi.mocked(window.api.plugins.statEntry).mockResolvedValue(null)
    vi.mocked(window.api.plugins.executeOperation).mockResolvedValue({ success: true })
    vi.mocked(window.api.util.enumerateFiles).mockResolvedValue([])
  })

  it('never deletes the destination folder to make room (merges per file instead)', async () => {
    vi.mocked(window.api.plugins.exists).mockResolvedValue(true)
    const opId = useOperationsStore.getState().enqueue({
      type: 'move',
      sourceEntries: [entry('/a/photos', 'photos', true)],
      sourcePluginId: 'local-filesystem',
      destinationDisplay: '/b',
      destinationLocationId: '/b',
      destinationPluginId: 'local-filesystem'
    })
    await executeOperation(opId)
    const calls = vi.mocked(window.api.plugins.executeOperation).mock.calls
    expect(calls.some(([, req]) => (req as { op: string }).op === 'delete')).toBe(false)
    expect(calls.some(([, req]) => (req as { op: string }).op === 'move')).toBe(false)
    expect(window.api.util.enumerateFiles).toHaveBeenCalled()
  })

  it('overwrites an existing file by rename, without deleting it first', async () => {
    vi.mocked(window.api.plugins.exists).mockResolvedValue(true)
    const opId = useOperationsStore.getState().enqueue({
      type: 'move',
      sourceEntries: [entry('/a/f.txt', 'f.txt')],
      sourcePluginId: 'local-filesystem',
      destinationDisplay: '/b',
      destinationLocationId: '/b',
      destinationPluginId: 'local-filesystem'
    })
    useOperationsStore.getState().updateOperation(opId, { overwritePolicy: 'overwrite-all' })
    await executeOperation(opId)
    const ops = vi
      .mocked(window.api.plugins.executeOperation)
      .mock.calls.map(([, req]) => (req as { op: string }).op)
    expect(ops).toEqual(['move'])
  })
})

describe('delete: trash vs permanent', () => {
  beforeEach(() => {
    useOperationsStore.setState({ operations: [], showDialog: false })
    vi.clearAllMocks()
    vi.mocked(window.api.plugins.executeOperation).mockResolvedValue({ success: true })
  })

  async function runDelete(pluginId: string, permanent?: boolean): Promise<unknown> {
    const opId = useOperationsStore.getState().enqueue({
      type: 'delete',
      sourceEntries: [entry('/a/f.txt', 'f.txt')],
      sourcePluginId: pluginId,
      destinationDisplay: '',
      destinationLocationId: '',
      destinationPluginId: pluginId,
      permanent
    })
    await executeOperation(opId)
    return vi.mocked(window.api.plugins.executeOperation).mock.calls[0][1]
  }

  it('sends local deletes to the trash', async () => {
    expect(await runDelete('local-filesystem')).toMatchObject({ op: 'delete', toTrash: true })
  })
  it('Shift+Delete bypasses the trash', async () => {
    expect(await runDelete('local-filesystem', true)).not.toHaveProperty('toTrash')
  })
  it('plugins without a trash delete permanently', async () => {
    expect(await runDelete('sftp')).not.toHaveProperty('toTrash')
  })
})

describe('LocalFilesystemPlugin real I/O', () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-safety-'))
  })
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('onlyIfEmpty leaves a non-empty folder alone and removes an empty one', async () => {
    const plugin = new LocalFilesystemPlugin()
    const full = path.join(tmp, 'full')
    const empty = path.join(tmp, 'empty')
    await fs.mkdir(full)
    await fs.mkdir(empty)
    await fs.writeFile(path.join(full, 'keep.txt'), 'precious')

    const res = await plugin.executeOperation({
      op: 'delete',
      onlyIfEmpty: true,
      entries: [entry(full, 'full', true), entry(empty, 'empty', true)]
    })
    expect(res.success).toBe(true)
    expect(await fs.readFile(path.join(full, 'keep.txt'), 'utf8')).toBe('precious')
    await expect(fs.stat(empty)).rejects.toThrow()
  })

  it('toTrash goes through the injected trash handler and never unlinks', async () => {
    const trashed: string[] = []
    const plugin = new LocalFilesystemPlugin({
      trashItem: async (p) => {
        trashed.push(p)
      }
    })
    const f = path.join(tmp, 'f.txt')
    await fs.writeFile(f, 'x')
    const res = await plugin.executeOperation({
      op: 'delete',
      toTrash: true,
      entries: [entry(f, 'f.txt')]
    })
    expect(res.success).toBe(true)
    expect(trashed).toEqual([f])
    expect(await fs.readFile(f, 'utf8')).toBe('x')
  })

  it('toTrash without a trash reports failure instead of deleting', async () => {
    const plugin = new LocalFilesystemPlugin()
    const f = path.join(tmp, 'f.txt')
    await fs.writeFile(f, 'x')
    const res = await plugin.executeOperation({
      op: 'delete',
      toTrash: true,
      entries: [entry(f, 'f.txt')]
    })
    expect(res.success).toBe(false)
    expect(await fs.readFile(f, 'utf8')).toBe('x')
  })

  it('a failed overwrite keeps the original file and leaves no temp litter', async () => {
    const plugin = new LocalFilesystemPlugin()
    await fs.writeFile(path.join(tmp, 'doc.txt'), 'ORIGINAL')
    const broken = new Readable({
      read() {
        this.push('partial new conte')
        this.destroy(new Error('connection dropped'))
      }
    })
    const res = await plugin.writeFromStream(tmp, 'doc.txt', broken)
    expect(res.success).toBe(false)
    expect(await fs.readFile(path.join(tmp, 'doc.txt'), 'utf8')).toBe('ORIGINAL')
    expect(await fs.readdir(tmp)).toEqual(['doc.txt'])
  })

  it('a successful overwrite replaces the content', async () => {
    const plugin = new LocalFilesystemPlugin()
    await fs.writeFile(path.join(tmp, 'doc.txt'), 'ORIGINAL')
    const res = await plugin.writeFromStream(tmp, 'doc.txt', Readable.from([Buffer.from('NEW')]))
    expect(res.success).toBe(true)
    expect(await fs.readFile(path.join(tmp, 'doc.txt'), 'utf8')).toBe('NEW')
    expect(await fs.readdir(tmp)).toEqual(['doc.txt'])
  })
})
