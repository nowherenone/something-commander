/**
 * UX round 2 (edge cases), on real temp directories:
 *  - broken links and link loops are LISTED (and can be renamed / deleted);
 *  - a link to a folder is a container (Enter follows it);
 *  - copy / move transfer a link AS a link — a link to ".." no longer drags
 *    the whole parent tree along;
 *  - one unreadable item is a per-item failure, the rest is still copied;
 *  - "a\b" is a legal name on POSIX.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as path from 'path'
import * as fs from 'fs/promises'
import {
  bindWindowApi,
  createHarness,
  describeFailure,
  makeEntry,
  resetOperationState,
  runOperation,
  type Harness
} from './helpers/plugin-harness'
import { invalidEntryName } from '../main/plugins/local-filesystem/safe-write'

const LOCAL = 'local-filesystem'
const posixOnly = process.platform === 'win32' ? it.skip : it
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
const unprivilegedPosix = process.platform === 'win32' || isRoot ? it.skip : it

let h: Harness
let tmp: string
const p = (...parts: string[]): string => path.join(tmp, ...parts)

beforeEach(async () => {
  resetOperationState()
  h = await createHarness()
  tmp = h.tmpDir
  bindWindowApi(h.manager)
})

afterEach(async () => {
  await fs.chmod(p('weird', 'locked'), 0o755).catch(() => {})
  await h.dispose()
})

async function isLink(target: string): Promise<boolean> {
  return (await fs.lstat(target)).isSymbolicLink()
}

describe('listing symbolic links', () => {
  posixOnly('lists broken links, loops and folder links; a folder link is a container', async () => {
    await fs.mkdir(p('weird', 'dir'), { recursive: true })
    await fs.writeFile(p('weird', 'file.txt'), 'f')
    await fs.symlink('/nonexistent-sc-test', p('weird', 'broken'))
    await fs.symlink('loop2', p('weird', 'loop1'))
    await fs.symlink('loop1', p('weird', 'loop2'))
    await fs.symlink('..', p('weird', 'uplink'))

    const { entries } = await h.local.readDirectory(p('weird'))
    const byName = new Map(entries.map((e) => [e.name, e]))
    expect([...byName.keys()].sort()).toEqual(['broken', 'dir', 'file.txt', 'loop1', 'loop2', 'uplink'])
    for (const n of ['broken', 'loop1', 'loop2']) {
      expect(byName.get(n)).toMatchObject({ isContainer: false, attributes: { symlink: true } })
    }
    expect(byName.get('uplink')).toMatchObject({ isContainer: true, attributes: { symlink: true } })
    // Enter follows it: the link's folder lists the parent's content.
    const through = await h.local.readDirectory(byName.get('uplink')!.id)
    expect(through.entries.map((e) => e.name)).toContain('weird')
  })

  posixOnly('a broken link can be renamed and deleted (the link, nothing else)', async () => {
    await fs.mkdir(p('weird'))
    await fs.symlink('/nonexistent-sc-test', p('weird', 'broken'))
    const renamed = await h.local.executeOperation({
      op: 'rename',
      entry: makeEntry(p('weird', 'broken'), 'broken'),
      newName: 'broken2'
    })
    expect(renamed.success).toBe(true)
    expect(await isLink(p('weird', 'broken2'))).toBe(true)

    const del = await h.manager.executeOperation(LOCAL, { op: 'delete', entries: [makeEntry(p('weird', 'broken2'), 'broken2')] })
    expect(del.success).toBe(true)
    expect(await fs.readdir(p('weird'))).toEqual([])
  })

  posixOnly('deleting a folder link removes the link, never the folder it points at', async () => {
    await fs.mkdir(p('target'))
    await fs.writeFile(p('target', 'keep.txt'), 'KEEP')
    await fs.symlink(p('target'), p('link'))
    const del = await h.manager.executeOperation(LOCAL, { op: 'delete', entries: [makeEntry(p('link'), 'link', true)] })
    expect(del.success).toBe(true)
    await expect(fs.lstat(p('link'))).rejects.toThrow()
    expect(await fs.readFile(p('target', 'keep.txt'), 'utf8')).toBe('KEEP')
  })
})

describe('copying links', () => {
  posixOnly('copies links AS links: a link to ".." does not copy the parent tree', async () => {
    await fs.mkdir(p('weird'))
    await fs.mkdir(p('big', 'many'), { recursive: true })
    await fs.writeFile(p('big', 'many', '1'), 'x')
    await fs.writeFile(p('weird', 'file.txt'), 'F')
    await fs.symlink('..', p('weird', 'uplink'))
    await fs.symlink('/nonexistent-sc-test', p('weird', 'broken'))
    await fs.symlink('file.txt', p('weird', 'filelink'))
    await fs.mkdir(p('dst'))

    const names = ['file.txt', 'uplink', 'broken', 'filelink']
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: LOCAL,
      sourceEntries: names.map((n) => makeEntry(p('weird', n), n, n === 'uplink')),
      destinationPluginId: LOCAL,
      destinationLocationId: p('dst')
    })
    expect(describeFailure(op)).toBe('')
    expect((await fs.readdir(p('dst'))).sort()).toEqual(['broken', 'file.txt', 'filelink', 'uplink'])
    for (const n of ['uplink', 'broken', 'filelink']) expect(await isLink(p('dst', n))).toBe(true)
    expect(await fs.readlink(p('dst', 'uplink'))).toBe('..')
    expect(await fs.readFile(p('dst', 'file.txt'), 'utf8')).toBe('F')
    // the sources are untouched
    expect(await isLink(p('weird', 'uplink'))).toBe(true)
  })

  posixOnly('a folder containing a link is copied with the link recreated inside', async () => {
    await fs.mkdir(p('src', 'sub'), { recursive: true })
    await fs.writeFile(p('src', 'sub', 'a.txt'), 'A')
    await fs.symlink('..', p('src', 'sub', 'up'))
    await fs.mkdir(p('dst'))
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(p('src'), 'src', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: p('dst')
    })
    expect(describeFailure(op)).toBe('')
    expect(await fs.readFile(p('dst', 'src', 'sub', 'a.txt'), 'utf8')).toBe('A')
    expect(await fs.readlink(p('dst', 'src', 'sub', 'up'))).toBe('..')
  })

  unprivilegedPosix('one unreadable folder is a per-item failure; everything else is copied', async () => {
    await fs.mkdir(p('weird', 'locked'), { recursive: true })
    await fs.writeFile(p('weird', 'locked', 'secret'), 's')
    await fs.writeFile(p('weird', 'ok.txt'), 'OK')
    await fs.chmod(p('weird', 'locked'), 0o000)
    await fs.mkdir(p('dst'))

    const op = await runOperation({
      type: 'copy',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(p('weird', 'locked'), 'locked', true), makeEntry(p('weird', 'ok.txt'), 'ok.txt')],
      destinationPluginId: LOCAL,
      destinationLocationId: p('dst')
    })
    expect(op?.status).not.toBe('error')
    expect(op?.failures.map((f) => f.name)).toEqual(['locked'])
    expect(op?.failures[0].message).toMatch(/Permission denied/)
    expect(await fs.readFile(p('dst', 'ok.txt'), 'utf8')).toBe('OK')
  })

  unprivilegedPosix('a move keeps an unreadable source folder', async () => {
    await fs.mkdir(p('weird', 'locked'), { recursive: true })
    await fs.writeFile(p('weird', 'locked', 'secret'), 's')
    await fs.chmod(p('weird', 'locked'), 0o000)
    // another device is not available in a test: an existing destination
    // folder forces the per-file (merge) path instead of one rename.
    await fs.mkdir(p('dst', 'weird'), { recursive: true })
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(p('weird'), 'weird', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: p('dst')
    })
    expect(op?.failures.length).toBeGreaterThan(0)
    await fs.chmod(p('weird', 'locked'), 0o755)
    expect(await fs.readFile(p('weird', 'locked', 'secret'), 'utf8')).toBe('s')
  })
})

describe('names', () => {
  it('a backslash is a name character on POSIX, a separator on Windows', () => {
    expect(invalidEntryName('a\\b', 'linux')).toBeNull()
    expect(invalidEntryName('a\\b', 'darwin')).toBeNull()
    expect(invalidEntryName('a\\b', 'win32')).toMatch(/cannot contain/)
    expect(invalidEntryName('a/b', 'linux')).toMatch(/cannot contain/)
  })

  posixOnly('renames a file to a name with a backslash on POSIX', async () => {
    await fs.writeFile(p('plain'), 'x')
    const res = await h.local.executeOperation({ op: 'rename', entry: makeEntry(p('plain'), 'plain'), newName: 'a\\b' })
    expect(res.success).toBe(true)
    expect(await fs.readdir(tmp)).toContain('a\\b')
  })
})
