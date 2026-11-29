/**
 * UX walkthrough, file-operations lane — data-loss regressions checked ON DISK.
 *
 *  - Inline rename / multi-rename onto an existing name silently replaced the
 *    other file (fs.rename semantics). The local plugin now refuses.
 *  - A new name with a path separator silently MOVED the item.
 *  - "." / ".." were accepted as names (mkdir ".." reported success).
 *  - A move under a new name went through `<dest>/<source name>` and replaced
 *    an unrelated file of that name on the way.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import { LocalFilesystemPlugin } from '../main/plugins/local-filesystem'
import { invalidEntryName } from '../main/plugins/local-filesystem/safe-write'
import type { OperationRequest } from '../shared/types'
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
import { resolveOverwriteAction } from '../renderer/src/services/file-operation-service'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))

let h: Harness
let local: LocalFilesystemPlugin
let dir: string
const p = (...parts: string[]): string => path.join(dir, ...parts)
const read = (file: string): Promise<string> => fs.readFile(file, 'utf8')
const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false)

beforeEach(async () => {
  h = await createHarness()
  local = h.local
  dir = h.tmpDir
  bindWindowApi(h.manager)
  resetOperationState()
})

afterEach(async () => {
  await h.dispose()
})

describe('local rename never destroys another entry', () => {
  it('refuses to rename a file onto an existing file — both keep their content', async () => {
    await fs.writeFile(p('a.txt'), 'AAA')
    await fs.writeFile(p('b.txt'), 'BBBB')

    const res = await local.executeOperation({
      op: 'rename',
      entry: makeEntry(p('a.txt'), 'a.txt'),
      newName: 'b.txt'
    })

    expect(res.success).toBe(false)
    expect(res.errors?.[0]?.message).toMatch(/already exists/i)
    expect(await read(p('a.txt'))).toBe('AAA')
    expect(await read(p('b.txt'))).toBe('BBBB')
  })

  it('refuses to rename a folder onto an existing (even empty) folder', async () => {
    await fs.mkdir(p('dir1'))
    await fs.writeFile(p('dir1', 'x.txt'), 'x')
    await fs.mkdir(p('dir3'))

    const res = await local.executeOperation({
      op: 'rename',
      entry: makeEntry(p('dir1'), 'dir1', true),
      newName: 'dir3'
    })

    expect(res.success).toBe(false)
    expect(await exists(p('dir1', 'x.txt'))).toBe(true)
    expect(await fs.readdir(p('dir3'))).toEqual([])
  })

  it('refuses a file onto a folder name and a folder onto a file name', async () => {
    await fs.writeFile(p('c.txt'), 'c')
    await fs.mkdir(p('dir1'))
    const a = await local.executeOperation({ op: 'rename', entry: makeEntry(p('c.txt'), 'c.txt'), newName: 'dir1' })
    const b = await local.executeOperation({ op: 'rename', entry: makeEntry(p('dir1'), 'dir1', true), newName: 'c.txt' })
    expect(a.success).toBe(false)
    expect(b.success).toBe(false)
    expect(await read(p('c.txt'))).toBe('c')
    expect((await fs.stat(p('dir1'))).isDirectory()).toBe(true)
  })

  // "a\\b" is a legal single name on POSIX (see ux2-edge-symlinks), refused on Windows.
  it.each(['sub/c.txt', '../escaped.txt', ...(process.platform === 'win32' ? ['a\\b'] : []), '.', '..', '', '   '])(
    'refuses the name %j (a rename is not a move)',
    async (newName) => {
      await fs.writeFile(p('c.txt'), 'c')
      await fs.mkdir(p('sub'))
      const res = await local.executeOperation({ op: 'rename', entry: makeEntry(p('c.txt'), 'c.txt'), newName })
      expect(res.success).toBe(false)
      expect(await read(p('c.txt'))).toBe('c')
      expect(await fs.readdir(p('sub'))).toEqual([])
      expect(await exists(path.join(dir, '..', 'escaped.txt'))).toBe(false)
    }
  )

  it('still renames to a free name, and allows a case-only rename of the file itself', async () => {
    await fs.writeFile(p('a.txt'), 'AAA')
    const ok = await local.executeOperation({ op: 'rename', entry: makeEntry(p('a.txt'), 'a.txt'), newName: 'z.txt' })
    expect(ok.success).toBe(true)
    expect(await read(p('z.txt'))).toBe('AAA')

    const caseOnly = await local.executeOperation({ op: 'rename', entry: makeEntry(p('z.txt'), 'z.txt'), newName: 'Z.TXT' })
    expect(caseOnly.success).toBe(true)
    expect(await read(p('Z.TXT'))).toBe('AAA')
  })

  it('replaces an existing file only with the explicit overwrite flag, and never a folder', async () => {
    await fs.writeFile(p('a.txt'), 'AAA')
    await fs.writeFile(p('b.txt'), 'BBBB')
    await fs.mkdir(p('d'))
    await fs.writeFile(p('d', 'keep.txt'), 'k')

    const onto = await local.executeOperation({
      op: 'rename',
      entry: makeEntry(p('a.txt'), 'a.txt'),
      newName: 'b.txt',
      overwrite: true
    } as OperationRequest)
    expect(onto.success).toBe(true)
    expect(await read(p('b.txt'))).toBe('AAA')

    const ontoDir = await local.executeOperation({
      op: 'rename',
      entry: makeEntry(p('b.txt'), 'b.txt'),
      newName: 'd',
      overwrite: true
    } as OperationRequest)
    expect(ontoDir.success).toBe(false)
    expect(await read(p('d', 'keep.txt'))).toBe('k')
  })

  it('invalidEntryName accepts ordinary names', () => {
    expect(invalidEntryName('report (copy).txt')).toBeNull()
    expect(invalidEntryName('.bashrc')).toBeNull()
    expect(invalidEntryName('日本 ünï')).toBeNull()
  })
})

describe('local move does not replace what it was not asked to', () => {
  it('refuses to move onto an existing file without the overwrite flag', async () => {
    await fs.mkdir(p('src'))
    await fs.mkdir(p('dst'))
    await fs.writeFile(p('src', 'a.txt'), 'new')
    await fs.writeFile(p('dst', 'a.txt'), 'old')

    const res = await local.executeOperation({
      op: 'move',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt')],
      destinationLocationId: p('dst'),
      destinationPluginId: 'local-filesystem'
    })
    expect(res.success).toBe(false)
    expect(await read(p('src', 'a.txt'))).toBe('new')
    expect(await read(p('dst', 'a.txt'))).toBe('old')
  })

  it('moves under a new name in one step (destinationName)', async () => {
    await fs.mkdir(p('src'))
    await fs.mkdir(p('dst'))
    await fs.writeFile(p('src', 'a.txt'), 'moved')
    await fs.writeFile(p('dst', 'a.txt'), 'bystander')

    const res = await local.executeOperation({
      op: 'move',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt')],
      destinationLocationId: p('dst'),
      destinationPluginId: 'local-filesystem',
      destinationName: 'b.txt'
    } as OperationRequest)
    expect(res.success).toBe(true)
    expect(await read(p('dst', 'b.txt'))).toBe('moved')
    expect(await read(p('dst', 'a.txt'))).toBe('bystander')
    expect(await exists(p('src', 'a.txt'))).toBe(false)
  })

  it('F6 with a new file name leaves a same-named bystander in the target alone (service path)', async () => {
    await fs.mkdir(p('src'))
    await fs.mkdir(p('dst'))
    await fs.writeFile(p('src', 'a.txt'), 'moved')
    await fs.writeFile(p('dst', 'a.txt'), 'bystander')

    const left = await runOperation({
      type: 'move',
      sourcePluginId: 'local-filesystem',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 5)],
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst'),
      destinationFileName: 'renamed.txt'
    })
    expect(left).toBeUndefined()
    expect(await read(p('dst', 'renamed.txt'))).toBe('moved')
    expect(await read(p('dst', 'a.txt'))).toBe('bystander')
  })

  it('F6 onto an existing file: Overwrite replaces it, Skip keeps both files', async () => {
    useSettingsStore.setState({ confirmOverwrite: true })
    await fs.mkdir(p('src'))
    await fs.mkdir(p('dst'))
    await fs.writeFile(p('src', 'a.txt'), 'new')
    await fs.writeFile(p('dst', 'a.txt'), 'old')

    const answer = (action: 'overwrite' | 'skip'): (() => void) =>
      useOperationsStore.subscribe((s) => {
        // Deferred: the store notifies before the executor starts waiting.
        if (s.operations.some((o) => o.overwritePrompt)) setTimeout(() => resolveOverwriteAction(action), 0)
      })

    let stop = answer('skip')
    await runOperation({
      type: 'move',
      sourcePluginId: 'local-filesystem',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 3)],
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    stop()
    expect(await read(p('src', 'a.txt'))).toBe('new')
    expect(await read(p('dst', 'a.txt'))).toBe('old')

    stop = answer('overwrite')
    await runOperation({
      type: 'move',
      sourcePluginId: 'local-filesystem',
      sourceEntries: [makeEntry(p('src', 'a.txt'), 'a.txt', false, 3)],
      destinationPluginId: 'local-filesystem',
      destinationLocationId: p('dst')
    })
    stop()
    expect(await exists(p('src', 'a.txt'))).toBe(false)
    expect(await read(p('dst', 'a.txt'))).toBe('new')
  })
})

describe('local createDirectory', () => {
  it.each(['..', '.', 'a/../b', ''])('refuses %j instead of reporting success', async (name) => {
    const res = await local.executeOperation({ op: 'createDirectory', parentLocationId: dir, name })
    expect(res.success).toBe(false)
  })

  it('fails when a file of that name is in the way, and creates nested chains', async () => {
    await fs.writeFile(p('a.txt'), 'A')
    const clash = await local.executeOperation({ op: 'createDirectory', parentLocationId: dir, name: 'a.txt' })
    expect(clash.success).toBe(false)
    expect(await read(p('a.txt'))).toBe('A')

    const nested = await local.executeOperation({ op: 'createDirectory', parentLocationId: dir, name: 'n1/n2/n3' })
    expect(nested.success).toBe(true)
    expect((await fs.stat(p('n1', 'n2', 'n3'))).isDirectory()).toBe(true)
  })

  it('reports a read-only parent as a failure', async () => {
    // Root ignores permissions; on Windows chmod cannot make a folder read-only.
    if (process.getuid?.() === 0 || process.platform === 'win32') return
    await fs.mkdir(p('ro'))
    await fs.chmod(p('ro'), 0o555)
    try {
      const res = await local.executeOperation({ op: 'createDirectory', parentLocationId: p('ro'), name: 'nope' })
      expect(res.success).toBe(false)
      expect(res.errors?.[0]?.message).toMatch(/EACCES|EPERM/)
    } finally {
      await fs.chmod(p('ro'), 0o755)
    }
  })
})
