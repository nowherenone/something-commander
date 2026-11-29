/**
 * Cross-plugin copy / move matrix.
 *
 * Drives the REAL renderer `executeOperation` (file-operation-service) with
 * `window.api` bound to a REAL PluginManager, across every pairing of:
 *
 *   sources       local dir · sftp / s3 / smb network drive · zip on disk ·
 *                 zip on a network drive · zip inside a zip (on disk and on a
 *                 network drive)
 *   destinations  local dir · sftp / s3 / smb network drive · zip on disk
 *
 * The network drives are strict in-memory plugins (helpers/memory-plugin):
 * they reject relative sftp paths, un-terminated S3 prefixes and writes into
 * directories nobody created — the exact ways uploads used to go wrong when
 * the service treated every id containing `::` as an archive.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as path from 'path'
import * as fs from 'fs/promises'
import { MemoryPlugin } from './helpers/memory-plugin'
import {
  bindWindowApi,
  createHarness,
  describeFailure,
  makeEntry,
  patternBytes,
  readAll,
  resetOperationState,
  runOperation,
  zipBuffer,
  type Harness
} from './helpers/plugin-harness'
import { toArchiveRootEntries } from '../renderer/src/utils/archive-ops'
import type { Entry } from '../shared/types'

const BIG = patternBytes(300 * 1024 + 7, 11)
const ODD = 'b ü #1 50%.txt'

/** Files under the source directory (paths relative to it). */
const TREE: Record<string, Buffer> = {
  'single.txt': Buffer.from('single'),
  'tree/a.txt': Buffer.from('aaa'),
  [`tree/sub/${ODD}`]: Buffer.from('odd name'),
  'tree/sub/deep/big.bin': BIG,
  'tree/zero.bin': Buffer.alloc(0)
}
const EMPTY_DIR = 'tree/empty-dir'

let h: Harness
let sftp: MemoryPlugin
let s3: MemoryPlugin
let smb: MemoryPlugin

interface Location {
  pluginId: string
  /** Directory id (as a panel's `tab.locationId` would hold it). */
  dir: string
}

type LocName =
  | 'local'
  | 'sftp'
  | 's3'
  | 'smb'
  | 'zip'
  | 'zip@sftp'
  | 'zip@s3'
  | 'zip-in-zip'
  | 'zip-in-zip@sftp'

const SOURCES: LocName[] = [
  'local',
  'sftp',
  's3',
  'smb',
  'zip',
  'zip@sftp',
  'zip@s3',
  'zip-in-zip',
  'zip-in-zip@sftp'
]
const WRITABLE_SOURCES: LocName[] = ['local', 'sftp', 's3', 'smb', 'zip']
const DESTS: LocName[] = ['local', 'sftp', 's3', 'smb', 'zip']

const treeZip = (): Promise<Buffer> => zipBuffer({ ...TREE, [`${EMPTY_DIR}/`]: '' })
const nestedZip = async (): Promise<Buffer> =>
  zipBuffer({ 'note.txt': 'outer', 'in/inner.zip': await treeZip() })

/** Create the source tree at a location and return it. */
async function makeSource(name: LocName): Promise<Location> {
  const seedMem = (mem: MemoryPlugin, base: string): string => {
    for (const [p, data] of Object.entries(TREE)) mem.seed(`${base}/${p}`, data)
    mem.seedDir(`${base}/${EMPTY_DIR}`)
    return mem.dirId(base)
  }
  switch (name) {
    case 'local': {
      const root = path.join(h.tmpDir, 'src')
      for (const [p, data] of Object.entries(TREE)) {
        const full = path.join(root, ...p.split('/'))
        await fs.mkdir(path.dirname(full), { recursive: true })
        await fs.writeFile(full, data)
      }
      await fs.mkdir(path.join(root, ...EMPTY_DIR.split('/')), { recursive: true })
      return { pluginId: 'local-filesystem', dir: root }
    }
    case 'sftp':
      return { pluginId: 'sftp', dir: seedMem(sftp, 'home/u/src') }
    case 's3':
      return { pluginId: 's3', dir: seedMem(s3, 'pre/src') }
    case 'smb':
      return { pluginId: 'smb', dir: seedMem(smb, 'src') }
    case 'zip': {
      const zipPath = path.join(h.tmpDir, 'src.zip')
      await fs.writeFile(zipPath, await treeZip())
      return { pluginId: 'archive', dir: `${zipPath}::` }
    }
    case 'zip@sftp':
      sftp.seed('home/u/pack.zip', await treeZip())
      return { pluginId: 'archive', dir: `sftp:${sftp.fileId('home/u/pack.zip')}::` }
    case 'zip@s3':
      s3.seed('pre/pack.zip', await treeZip())
      return { pluginId: 'archive', dir: `s3:${s3.fileId('pre/pack.zip')}::` }
    case 'zip-in-zip': {
      const outer = path.join(h.tmpDir, 'outer.zip')
      await fs.writeFile(outer, await nestedZip())
      return { pluginId: 'archive', dir: `archive:${outer}::in/inner.zip::` }
    }
    case 'zip-in-zip@sftp':
      sftp.seed('home/u/outer.zip', await nestedZip())
      return {
        pluginId: 'archive',
        dir: `archive:sftp:${sftp.fileId('home/u/outer.zip')}::in/inner.zip::`
      }
  }
}

/** Create an empty destination directory at a location and return it. */
async function makeDest(name: LocName): Promise<Location> {
  switch (name) {
    case 'local': {
      const root = path.join(h.tmpDir, 'dst')
      await fs.mkdir(root)
      return { pluginId: 'local-filesystem', dir: root }
    }
    case 'sftp':
      sftp.seedDir('home/u/dst')
      return { pluginId: 'sftp', dir: sftp.dirId('home/u/dst') }
    case 's3':
      s3.seedDir('pre/dst')
      return { pluginId: 's3', dir: s3.dirId('pre/dst') }
    case 'smb':
      smb.seedDir('dst')
      return { pluginId: 'smb', dir: smb.dirId('dst') }
    case 'zip':
      return { pluginId: 'archive', dir: `${path.join(h.tmpDir, 'out.zip')}::packed/` }
    default:
      throw new Error(`${name} is not a writable destination`)
  }
}

/** Entries of a directory, as a panel would hold them. */
async function entriesOf(loc: Location, names: string[]): Promise<Entry[]> {
  const { entries } = await h.manager.readDirectory(loc.pluginId, loc.dir)
  return names.map((n) => {
    const e = entries.find((x) => x.name === n)
    if (!e) throw new Error(`"${n}" not listed in ${loc.dir} (have: ${entries.map((x) => x.name)})`)
    return e
  })
}

/** Every file under a location (relative path → bytes) plus its directories. */
async function snapshot(loc: Location): Promise<{ files: Record<string, Buffer>; dirs: string[] }> {
  const files: Record<string, Buffer> = {}
  const dirs: string[] = []
  const plugin = h.manager.get(loc.pluginId)!
  const walk = async (dirId: string, rel: string): Promise<void> => {
    let entries: Entry[]
    try {
      entries = (await h.manager.readDirectory(loc.pluginId, dirId)).entries
    } catch {
      return // destination archive not created at all
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name
      if (e.isContainer) {
        dirs.push(relPath)
        await walk(e.id, relPath)
      } else {
        files[relPath] = await readAll(await plugin.createReadStream!(e.id))
      }
    }
  }
  await walk(loc.dir, '')
  return { files, dirs: dirs.sort() }
}

function expectFiles(actual: Record<string, Buffer>, expected: Record<string, Buffer>): void {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort())
  for (const [p, data] of Object.entries(expected)) {
    expect(actual[p].equals(data), `content of ${p}`).toBe(true)
  }
}

/** The destination dir id as the confirm dialog hands it over: trailing separators stripped. */
const asTypedInDialog = (dirId: string): string => dirId.replace(/[/\\]+$/, '') || dirId

beforeEach(async () => {
  sftp = new MemoryPlugin({ style: 'sftp' })
  s3 = new MemoryPlugin({ style: 's3' })
  smb = new MemoryPlugin({ style: 'smb' })
  h = await createHarness([sftp, s3, smb])
  resetOperationState()
  bindWindowApi(h.manager)
})

afterEach(async () => {
  await h.dispose()
})

describe('copy matrix (folder tree + a single file)', () => {
  const cases = SOURCES.flatMap((src) => DESTS.map((dst) => [src, dst] as const))

  it.each(cases)('%s → %s', async (srcName, dstName) => {
    const src = await makeSource(srcName)
    const dst = await makeDest(dstName)

    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree', 'single.txt']),
      destinationPluginId: dst.pluginId,
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')

    const after = await snapshot(dst)
    expectFiles(after.files, TREE)
    // Archives only hold directories that contain something.
    if (dst.pluginId !== 'archive') expect(after.dirs).toContain(EMPTY_DIR)
    // Copy leaves the source intact.
    expectFiles((await snapshot(src)).files, TREE)
  })
})

describe('destination typed in the confirm dialog (trailing separator stripped)', () => {
  it.each(DESTS)('local → %s: folder tree', async (dstName) => {
    const src = await makeSource('local')
    const dst = await makeDest(dstName)
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree', 'single.txt']),
      destinationPluginId: dst.pluginId,
      destinationLocationId: asTypedInDialog(dst.dir)
    })
    expect(describeFailure(op)).toBe('')
    expectFiles((await snapshot(dst)).files, TREE)
  })

  it.each(DESTS)('local → %s: single file under a new name', async (dstName) => {
    const src = await makeSource('local')
    const dst = await makeDest(dstName)
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['single.txt']),
      destinationPluginId: dst.pluginId,
      destinationLocationId: asTypedInDialog(dst.dir),
      destinationFileName: 'renamed ü #2.txt'
    })
    expect(describeFailure(op)).toBe('')
    expectFiles((await snapshot(dst)).files, { 'renamed ü #2.txt': TREE['single.txt'] })
  })

  it.each(['sftp', 's3'] as const)('local → root of the %s drive', async (dstName) => {
    const src = await makeSource('local')
    const mem = dstName === 'sftp' ? sftp : s3
    // Dialog form of the root: `conn::` (sftp's `conn::/` loses its slash).
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree', 'single.txt']),
      destinationPluginId: dstName,
      destinationLocationId: `${mem.conn}::`
    })
    expect(describeFailure(op)).toBe('')
    expectFiles((await snapshot({ pluginId: dstName, dir: mem.root })).files, TREE)
  })
})

describe('regression: uploads to sftp / s3 land where the user pointed', () => {
  it('sftp: file goes to the absolute remote path, in directories that were created', async () => {
    const src = await makeSource('local')
    const dst = await makeDest('sftp')
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree']),
      destinationPluginId: 'sftp',
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')
    expect(sftp.read('home/u/dst/tree/a.txt')?.toString()).toBe('aaa')
    expect(sftp.read(`home/u/dst/tree/sub/${ODD}`)?.toString()).toBe('odd name')
    expect(sftp.hasDir('home/u/dst/tree/sub/deep')).toBe(true)
    // Every write was addressed to an absolute directory of this connection.
    const writes = sftp.log.filter((l) => l.startsWith('write '))
    expect(writes.length).toBe(4)
    for (const w of writes) expect(w).toMatch(/^write user@host:22::\/home\/u\/dst\/tree/)
  })

  it('s3: keys keep the "/" between folder and file name', async () => {
    const src = await makeSource('local')
    const dst = await makeDest('s3')
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree', 'single.txt']),
      destinationPluginId: 's3',
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')
    expect(s3.filePaths()).toEqual(Object.keys(TREE).map((p) => `pre/dst/${p}`).sort())
    expect(s3.hasDir(`pre/dst/${EMPTY_DIR}`)).toBe(true)
  })
})

describe('move matrix', () => {
  const cases = WRITABLE_SOURCES.flatMap((src) => DESTS.map((dst) => [src, dst] as const))

  it.each(cases)('%s → %s', async (srcName, dstName) => {
    const src = await makeSource(srcName)
    const dst = await makeDest(dstName)

    const op = await runOperation({
      type: 'move',
      sourcePluginId: src.pluginId,
      sourceEntries: await entriesOf(src, ['tree', 'single.txt']),
      destinationPluginId: dst.pluginId,
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')

    expectFiles((await snapshot(dst)).files, TREE)
    const left = await snapshot(src)
    expect(Object.keys(left.files)).toEqual([])
    // The moved folder itself is gone too (archives keep no empty folders to check).
    if (src.pluginId !== 'archive') expect(left.dirs).toEqual([])
  })

  it.each(['zip@sftp', 'zip-in-zip', 'zip-in-zip@sftp'] as const)(
    'moving out of a read-only archive (%s) copies the bytes and leaves the archive intact',
    async (srcName) => {
      const src = await makeSource(srcName)
      const dst = await makeDest('local')
      await runOperation({
        type: 'move',
        sourcePluginId: src.pluginId,
        sourceEntries: await entriesOf(src, ['single.txt']),
        destinationPluginId: dst.pluginId,
        destinationLocationId: dst.dir
      })
      // The bytes arrive…
      expectFiles((await snapshot(dst)).files, { 'single.txt': TREE['single.txt'] })
      // …and the archive, which cannot be modified, still has everything.
      expectFiles((await snapshot(src)).files, TREE)
    }
  )
})

describe('writing into read-only archives fails loudly', () => {
  it.each(['zip@sftp', 'zip@s3', 'zip-in-zip', 'zip-in-zip@sftp'] as const)(
    'copy local → %s reports every file as failed',
    async (dstName) => {
      const src = await makeSource('local')
      const dst = await makeSource(dstName) // an existing read-only archive
      const op = await runOperation({
        type: 'copy',
        sourcePluginId: src.pluginId,
        sourceEntries: await entriesOf(src, ['single.txt']),
        destinationPluginId: 'archive',
        destinationLocationId: `${dst.dir}new/`
      })
      expect(op).toBeDefined()
      expect(op!.status).toBe('error')
      expect(op!.failures).toHaveLength(1)
      expect(op!.failures[0].message).toMatch(/read-only|remote archives/i)
      // Nothing was added to the archive.
      expectFiles((await snapshot(dst)).files, TREE)
    }
  )
})

describe('unpack (Alt+F9): whole archive → folder', () => {
  /** [where the archive file lives, directory holding it, its name] */
  const archives = [
    ['local-filesystem', 'local'],
    ['sftp', 'sftp'],
    ['s3', 's3'],
    ['smb', 'smb'],
    ['archive', 'inside another zip']
  ] as const

  async function placeArchive(where: (typeof archives)[number][0]): Promise<Location> {
    const zip = await treeZip()
    switch (where) {
      case 'local-filesystem': {
        const dir = path.join(h.tmpDir, 'archives')
        await fs.mkdir(dir)
        await fs.writeFile(path.join(dir, 'pack.zip'), zip)
        return { pluginId: where, dir }
      }
      case 'sftp':
        sftp.seed('home/u/archives/pack.zip', zip)
        return { pluginId: where, dir: sftp.dirId('home/u/archives') }
      case 's3':
        s3.seed('pre/archives/pack.zip', zip)
        return { pluginId: where, dir: s3.dirId('pre/archives') }
      case 'smb':
        smb.seed('archives/pack.zip', zip)
        return { pluginId: where, dir: smb.dirId('archives') }
      case 'archive': {
        const outer = path.join(h.tmpDir, 'outer.zip')
        await fs.writeFile(outer, await zipBuffer({ 'archives/pack.zip': zip }))
        return { pluginId: where, dir: `${outer}::archives/` }
      }
    }
  }

  const cases = archives.flatMap(([where, label]) =>
    (['local', 'sftp', 's3'] as const).map((dst) => [label, dst, where] as const)
  )

  it.each(cases)('archive on %s → %s', async (_label, dstName, where) => {
    const panel = await placeArchive(where)
    const dst = await makeDest(dstName)
    // What useFileOperations enqueues for the selected archive file(s).
    const roots = toArchiveRootEntries(await entriesOf(panel, ['pack.zip']), panel.pluginId)

    const op = await runOperation({
      type: 'copy',
      sourcePluginId: 'archive',
      sourceEntries: roots,
      destinationPluginId: dst.pluginId,
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')
    expectFiles((await snapshot(dst)).files, TREE)
  })

  it('the pre-fix id (entry id + "::" without the plugin prefix) cannot read a remote archive', async () => {
    const panel = await placeArchive('sftp')
    const dst = await makeDest('local')
    const [file] = await entriesOf(panel, ['pack.zip'])
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: 'archive',
      sourceEntries: [{ ...file, id: `${file.id}::` }],
      destinationPluginId: dst.pluginId,
      destinationLocationId: dst.dir
    })
    // It is treated as a local path — and now says so instead of "succeeding" with nothing.
    expect(op?.status).toBe('error')
    expect(Object.keys((await snapshot(dst)).files)).toEqual([])
  })
})

describe('nested archive spool files', () => {
  it('are removed when the archive plugin is disposed', async () => {
    const src = await makeSource('zip-in-zip@sftp')
    await h.manager.readDirectory('archive', src.dir)
    const spoolDir = await (h.archive as unknown as { spoolDir: Promise<string> | null }).spoolDir
    expect(spoolDir).toBeTruthy()
    expect((await fs.readdir(spoolDir!)).length).toBe(1)
    await h.archive.dispose()
    await expect(fs.access(spoolDir!)).rejects.toThrow()
  })

  it('re-reads the inner archive after the outer one changes', async () => {
    const outer = path.join(h.tmpDir, 'outer.zip')
    await fs.writeFile(outer, await zipBuffer({ 'inner.zip': await zipBuffer({ 'v1.txt': 'one' }) }))
    const rootId = `archive:${outer}::inner.zip::`
    const names = async (): Promise<string[]> =>
      (await h.manager.readDirectory('archive', rootId)).entries.map((e) => e.name)
    expect(await names()).toEqual(['v1.txt'])
    await fs.writeFile(
      outer,
      await zipBuffer({ 'inner.zip': await zipBuffer({ 'v2.txt': 'two', 'more.txt': 'three' }) })
    )
    expect((await names()).sort()).toEqual(['more.txt', 'v2.txt'])
  })
})

describe('entries a panel hands over are plain listing entries', () => {
  it('makeEntry-built ids work the same as listed ones', async () => {
    await makeSource('sftp')
    const dst = await makeDest('s3')
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: 'sftp',
      sourceEntries: [makeEntry(sftp.fileId('home/u/src/single.txt'), 'single.txt', false, 6)],
      destinationPluginId: 's3',
      destinationLocationId: dst.dir
    })
    expect(describeFailure(op)).toBe('')
    expect(s3.read('pre/dst/single.txt')?.toString()).toBe('single')
  })
})
