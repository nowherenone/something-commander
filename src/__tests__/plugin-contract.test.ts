/**
 * BrowsePlugin contract suite.
 *
 * The same assertions run against every kind of location the app can browse:
 * the in-memory "network drive" in each remote id grammar (sftp / s3 / smb),
 * the real local filesystem, zip archives on disk and on a network drive, and
 * archives nested inside archives — including the owner's favourite, "a file
 * inside an archive inside another archive on a network drive".
 *
 * Everything goes through the real PluginManager, so plugin-to-plugin reads
 * (archive → network plugin, archive → archive) are the production code path.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as path from 'path'
import * as fs from 'fs/promises'
import { Readable } from 'stream'
import { MemoryPlugin, type MemoryIdStyle } from './helpers/memory-plugin'
import {
  createHarness,
  makeEntry,
  patternBytes,
  readAll,
  zipBuffer,
  type Harness
} from './helpers/plugin-harness'
import { joinLocation } from '../shared/location-id'
import type { Entry } from '../shared/types'

/** > every stream highWaterMark in play (256 KiB local / zip, 64 KiB memory). */
const BIG = patternBytes(700 * 1024 + 13, 7)
const AWKWARD_NAME = 'ünï cödé #1 100% (b) [c].txt'

/** The tree every fixture starts with. */
const SEED: Record<string, Buffer> = {
  'a.txt': Buffer.from('alpha'),
  'one.bin': Buffer.from([0x42]),
  'empty.bin': Buffer.alloc(0),
  'big.bin': BIG,
  'dir/sub/n.txt': Buffer.from('nested'),
  [`dir/${AWKWARD_NAME}`]: Buffer.from('awkward'),
  'sp ace/x y.txt': Buffer.from('spaces')
}

interface Fixture {
  pluginId: string
  /** Directory id holding the seeded tree. */
  root: string
  write: boolean
  mkdir: boolean
  remove: boolean
}

interface FixtureDef {
  name: string
  setup(h: Harness): Promise<Fixture>
  /** Extra plugins to register before setup. */
  plugins?: () => MemoryPlugin[]
}

function memoryFixture(style: MemoryIdStyle): FixtureDef {
  const mem = new MemoryPlugin({ style })
  return {
    name: `memory network drive (${style}-style ids)`,
    plugins: () => [mem],
    async setup() {
      for (const [p, data] of Object.entries(SEED)) mem.seed(`base/${p}`, data)
      return { pluginId: style, root: mem.dirId('base'), write: true, mkdir: true, remove: true }
    }
  }
}

/** Zip holding SEED, stored on a memory network drive. */
function networkZipFixture(style: MemoryIdStyle): FixtureDef {
  const mem = new MemoryPlugin({ style })
  return {
    name: `zip on a ${style}-style network drive`,
    plugins: () => [mem],
    async setup() {
      mem.seed('share/data.zip', await zipBuffer(SEED))
      return {
        pluginId: 'archive',
        root: `${style}:${mem.fileId('share/data.zip')}::`,
        write: false,
        mkdir: false,
        remove: false
      }
    }
  }
}

const FIXTURES: FixtureDef[] = [
  memoryFixture('sftp'),
  memoryFixture('s3'),
  memoryFixture('smb'),
  {
    name: 'local filesystem',
    async setup(h) {
      const root = path.join(h.tmpDir, 'local-root')
      for (const [p, data] of Object.entries(SEED)) {
        const full = path.join(root, ...p.split('/'))
        await fs.mkdir(path.dirname(full), { recursive: true })
        await fs.writeFile(full, data)
      }
      return { pluginId: 'local-filesystem', root, write: true, mkdir: true, remove: true }
    }
  },
  {
    name: 'zip on the local filesystem',
    async setup(h) {
      const zipPath = path.join(h.tmpDir, 'data.zip')
      await fs.writeFile(zipPath, await zipBuffer(SEED))
      return { pluginId: 'archive', root: `${zipPath}::`, write: true, mkdir: false, remove: true }
    }
  },
  networkZipFixture('sftp'),
  networkZipFixture('s3'),
  networkZipFixture('smb'),
  {
    name: 'zip inside a zip on the local filesystem',
    async setup(h) {
      const outer = path.join(h.tmpDir, 'outer.zip')
      await fs.writeFile(
        outer,
        await zipBuffer({ 'readme.txt': 'outer', 'in/inner.zip': await zipBuffer(SEED) })
      )
      return {
        pluginId: 'archive',
        root: `archive:${outer}::in/inner.zip::`,
        write: false,
        mkdir: false,
        remove: false
      }
    }
  },
  (() => {
    const mem = new MemoryPlugin({ style: 'sftp' })
    return {
      name: 'zip inside a zip on an sftp-style network drive',
      plugins: () => [mem],
      async setup() {
        mem.seed(
          'net/outer.zip',
          await zipBuffer({ 'readme.txt': 'outer', 'in/inner.zip': await zipBuffer(SEED) })
        )
        return {
          pluginId: 'archive',
          root: `archive:sftp:${mem.fileId('net/outer.zip')}::in/inner.zip::`,
          write: false,
          mkdir: false,
          remove: false
        }
      }
    } satisfies FixtureDef
  })(),
  (() => {
    const mem = new MemoryPlugin({ style: 's3' })
    return {
      name: 'zip inside a zip inside a zip on an s3-style network drive',
      plugins: () => [mem],
      async setup() {
        const inner = await zipBuffer(SEED)
        const middle = await zipBuffer({ 'deep/inner.zip': inner })
        mem.seed('bucket-dir/outer.zip', await zipBuffer({ 'middle.zip': middle }))
        return {
          pluginId: 'archive',
          root: `archive:archive:s3:${mem.fileId('bucket-dir/outer.zip')}::middle.zip::deep/inner.zip::`,
          write: false,
          mkdir: false,
          remove: false
        }
      }
    } satisfies FixtureDef
  })()
]

describe.each(FIXTURES)('plugin contract: $name', (def) => {
  let h: Harness
  let fx: Fixture
  const child = (rel: string, isDir = false): string => joinLocation(fx.pluginId, fx.root, rel, isDir)
  const list = async (id: string): Promise<Entry[]> => (await h.manager.readDirectory(fx.pluginId, id)).entries
  const plugin = () => h.manager.get(fx.pluginId)!

  beforeAll(async () => {
    h = await createHarness(def.plugins?.() ?? [])
    fx = await def.setup(h)
  })

  afterAll(async () => {
    await h.dispose()
  })

  // ── read side ───────────────────────────────────────────────────────────

  it('lists the root: files and folders, each exactly once', async () => {
    const entries = await list(fx.root)
    const names = entries.map((e) => `${e.name}${e.isContainer ? '/' : ''}`).sort()
    expect(names).toEqual(['a.txt', 'big.bin', 'dir/', 'empty.bin', 'one.bin', 'sp ace/'])
  })

  it('list, stat, exists and getSize agree for every entry in the tree', async () => {
    const seen: string[] = []
    const walk = async (dirId: string, rel: string): Promise<void> => {
      for (const e of await list(dirId)) {
        const relPath = rel ? `${rel}/${e.name}` : e.name
        seen.push(relPath + (e.isContainer ? '/' : ''))
        expect(await h.manager.exists(fx.pluginId, e.id), `exists(${e.id})`).toBe(true)
        const st = await h.manager.statEntry(fx.pluginId, e.id)
        expect(st, `statEntry(${e.id})`).not.toBeNull()
        expect(!!st!.isDirectory, `isDirectory(${e.id})`).toBe(e.isContainer)
        if (e.isContainer) {
          await walk(e.id, relPath)
        } else {
          const expected = SEED[relPath]
          expect(expected, `unexpected file ${relPath}`).toBeDefined()
          expect(e.size, `listed size of ${relPath}`).toBe(expected.length)
          expect(st!.size, `stat size of ${relPath}`).toBe(expected.length)
          expect(await h.manager.getSize(fx.pluginId, e.id)).toBe(expected.length)
        }
      }
    }
    await walk(fx.root, '')
    expect(seen.filter((s) => !s.endsWith('/')).sort()).toEqual(Object.keys(SEED).sort())
  })

  it('entry ids are the ones the shared id codec builds', async () => {
    const byName = new Map((await list(fx.root)).map((e) => [e.name, e]))
    expect(byName.get('a.txt')!.id).toBe(child('a.txt'))
    expect(byName.get('dir')!.id).toBe(child('dir', true))
    const inDir = await list(byName.get('dir')!.id)
    expect(inDir.find((e) => e.name === AWKWARD_NAME)!.id).toBe(child(`dir/${AWKWARD_NAME}`))
  })

  it('parentId of a subfolder listing leads back to the folder that lists it', async () => {
    const dir = (await list(fx.root)).find((e) => e.name === 'dir')!
    const sub = (await list(dir.id)).find((e) => e.name === 'sub')!
    const subListing = await h.manager.readDirectory(fx.pluginId, sub.id)
    expect(subListing.parentId).not.toBeNull()
    const back = await list(subListing.parentId!)
    expect(back.map((e) => e.id)).toContain(sub.id)
  })

  it('reports missing entries as missing', async () => {
    expect(await h.manager.exists(fx.pluginId, child('nope.txt'))).toBe(false)
    expect(await h.manager.statEntry(fx.pluginId, child('nope.txt'))).toBeNull()
    expect(await h.manager.exists(fx.pluginId, child('dir/nope/deeper.txt'))).toBe(false)
  })

  it.each(Object.keys(SEED))('streams %s byte-for-byte', async (rel) => {
    const data = await readAll(await plugin().createReadStream!(child(rel)))
    expect(data.equals(SEED[rel])).toBe(true)
  })

  it('readAt slices equal the same ranges of the full stream', async () => {
    const id = child('big.bin')
    const size = BIG.length
    const ranges: Array<[number, number]> = [
      [0, 1],
      [0, 4096],
      [1, 65536],
      [256 * 1024 - 3, 7], // straddles a 256 KiB chunk boundary
      [size - 10, 10],
      [size - 5, 100], // runs past the end → short read
      [0, size]
    ]
    for (const [offset, length] of ranges) {
      const got = await h.manager.readAt(fx.pluginId, id, offset, length)
      const want = BIG.subarray(offset, Math.min(size, offset + length))
      expect(got.equals(want), `readAt(${offset}, ${length})`).toBe(true)
    }
    expect((await h.manager.readAt(fx.pluginId, id, size, 16)).length).toBe(0)
    expect((await h.manager.readAt(fx.pluginId, child('empty.bin'), 0, 16)).length).toBe(0)
  })

  it('enumerates a folder with destination ids under the destination directory', async () => {
    const dir = (await list(fx.root)).find((e) => e.name === 'dir')!
    const items = await h.manager.enumerateFiles(fx.pluginId, [dir.id], '/dest/root')
    const files = items.filter((i) => !i.isDirectory)
    expect(files.map((f) => f.relativePath).sort()).toEqual([`dir/${AWKWARD_NAME}`, 'dir/sub/n.txt'].sort())
    for (const f of files) {
      expect(f.destPath).toBe(`/dest/root/${f.relativePath}`)
      expect(f.size).toBe(SEED[f.relativePath].length)
    }
    const single = await h.manager.enumerateFiles(fx.pluginId, [child('a.txt')], '/dest/root')
    expect(single).toEqual([
      { sourcePath: child('a.txt'), destPath: '/dest/root/a.txt', size: 5, isDirectory: false, relativePath: 'a.txt' }
    ])
  })

  it('fails loudly when asked to enumerate something that is not there', async () => {
    // Either the whole scan rejects, or (local filesystem: one unreadable
    // item must not abort a multi-item operation) the missing item comes
    // back flagged with a scanError — never as something to copy.
    const run = h.manager.enumerateFiles(fx.pluginId, [joinLocation(fx.pluginId, fx.root, 'no-such-dir', true)], '/dest')
    const outcome = await run.then((items) => items, (err: unknown) => err)
    if (Array.isArray(outcome)) {
      expect(outcome.length).toBeGreaterThan(0)
      for (const item of outcome) expect((item as { scanError?: string }).scanError).toBeTruthy()
    } else {
      expect(outcome).toBeInstanceOf(Error)
    }
  })

  // ── write side ──────────────────────────────────────────────────────────

  const write = (dirId: string, name: string, data: Buffer) =>
    plugin().writeFromStream!(dirId, name, Readable.from(data.length ? [data] : []))

  it('declares write support truthfully', async () => {
    const res = await write(fx.root, 'probe.txt', Buffer.from('probe'))
    if (fx.write) {
      expect(res.error).toBeUndefined()
      expect(res.success).toBe(true)
    } else {
      // Read-only locations must refuse — never pretend it worked.
      expect(res.success).toBe(false)
      expect(res.error).toMatch(/read-only|remote archives/i)
      expect(await h.manager.exists(fx.pluginId, child('probe.txt'))).toBe(false)
    }
  })

  describe('writes', () => {
    it.each([
      ['0 bytes', Buffer.alloc(0)],
      ['1 byte', Buffer.from([0x7f])],
      ['larger than any highWaterMark', patternBytes(600 * 1024 + 1, 3)]
    ])('write → read round trip: %s', async (label, data) => {
      if (!fx.write) return
      const name = `rt-${label.replace(/\W+/g, '-')}.bin`
      const res = await write(fx.root, name, data)
      expect(res.error).toBeUndefined()
      expect(res.success).toBe(true)
      expect(res.bytesWritten).toBe(data.length)
      const id = child(name)
      expect(await h.manager.exists(fx.pluginId, id)).toBe(true)
      expect(await h.manager.getSize(fx.pluginId, id)).toBe(data.length)
      expect((await readAll(await plugin().createReadStream!(id))).equals(data)).toBe(true)
      expect((await list(fx.root)).find((e) => e.name === name)?.size).toBe(data.length)
    })

    it('overwrites an existing file with the new bytes', async () => {
      if (!fx.write) return
      await write(fx.root, 'ow.txt', Buffer.from('first version, longer'))
      const res = await write(fx.root, 'ow.txt', Buffer.from('second'))
      expect(res.success).toBe(true)
      expect((await readAll(await plugin().createReadStream!(child('ow.txt')))).toString()).toBe('second')
      expect((await list(fx.root)).filter((e) => e.name === 'ow.txt')).toHaveLength(1)
    })

    it('writes names with unicode, spaces, # and % into an existing subfolder', async () => {
      if (!fx.write) return
      const name = 'нов файл #2 50% & co.txt'
      const res = await write(child('sp ace', true), name, Buffer.from('odd'))
      expect(res.error).toBeUndefined()
      const id = child(`sp ace/${name}`)
      expect((await readAll(await plugin().createReadStream!(id))).toString()).toBe('odd')
      expect((await list(child('sp ace', true))).map((e) => e.name)).toContain(name)
    })

    it('saves editor content through PluginManager.writeEntryContent', async () => {
      if (!fx.write) return
      const id = child('dir/sub/saved.txt')
      const res = await h.manager.writeEntryContent(fx.pluginId, id, 'saved by editor')
      expect(res.error).toBeUndefined()
      expect((await readAll(await plugin().createReadStream!(id))).toString()).toBe('saved by editor')
    })
  })

  describe('directories', () => {
    it('createDirectory is idempotent', async () => {
      if (!fx.mkdir) return
      const req = { op: 'createDirectory' as const, parentLocationId: fx.root, name: 'made dir #1' }
      expect((await h.manager.executeOperation(fx.pluginId, req)).success).toBe(true)
      expect((await h.manager.executeOperation(fx.pluginId, req)).success).toBe(true)
      const id = child('made dir #1', true)
      expect(await h.manager.exists(fx.pluginId, id)).toBe(true)
      expect((await h.manager.statEntry(fx.pluginId, id))?.isDirectory).toBe(true)
      expect((await list(fx.root)).filter((e) => e.name === 'made dir #1')).toHaveLength(1)
    })

    it('delete with onlyIfEmpty leaves a non-empty folder alone', async () => {
      if (!fx.remove || !fx.mkdir) return
      await write(child('sp ace', true), 'keep.txt', Buffer.from('k'))
      await h.manager.executeOperation(fx.pluginId, {
        op: 'delete',
        onlyIfEmpty: true,
        entries: [makeEntry(child('sp ace', true), 'sp ace', true)]
      })
      expect(await h.manager.exists(fx.pluginId, child('sp ace/keep.txt'))).toBe(true)
    })

    it('deletes a file, then a folder recursively', async () => {
      if (!fx.remove) return
      const fileRes = await h.manager.executeOperation(fx.pluginId, {
        op: 'delete',
        entries: [makeEntry(child('one.bin'), 'one.bin')]
      })
      expect(fileRes.errors).toBeUndefined()
      expect(await h.manager.exists(fx.pluginId, child('one.bin'))).toBe(false)

      const dirRes = await h.manager.executeOperation(fx.pluginId, {
        op: 'delete',
        entries: [makeEntry(child('dir', true), 'dir', true)]
      })
      expect(dirRes.errors).toBeUndefined()
      expect(await h.manager.exists(fx.pluginId, child('dir/sub/n.txt'))).toBe(false)
      expect(await h.manager.exists(fx.pluginId, child(`dir/${AWKWARD_NAME}`))).toBe(false)
      expect((await list(fx.root)).map((e) => e.name)).not.toContain('dir')
      // Siblings untouched.
      expect(await h.manager.exists(fx.pluginId, child('a.txt'))).toBe(true)
    })

    it('refuses to delete from a read-only location', async () => {
      if (fx.remove) return
      const res = await h.manager.executeOperation(fx.pluginId, {
        op: 'delete',
        entries: [makeEntry(child('a.txt'), 'a.txt')]
      })
      expect(res.success).toBe(false)
      expect(res.errors?.[0]?.message).toMatch(/read-only|remote archives/i)
      expect(await h.manager.exists(fx.pluginId, child('a.txt'))).toBe(true)
    })
  })
})
