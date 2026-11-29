/**
 * UX walkthrough regressions, archive lane — against real archives on disk:
 *  - `tar czf x.tgz .` archives opened as one folder called "."
 *  - copying into a tar dropped empty directories and broke the listing
 *  - F7 inside an archive did nothing
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import { Readable } from 'stream'
import * as tar from 'tar'
import { ArchivePlugin } from '../main/plugins/archive'
import { normalizeTarPath } from '../main/plugins/archive/drivers/tar'
import { unsupportedArchiveKind } from '../main/plugins/archive/utils'

let tmp: string
let plugin: ArchivePlugin

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ux-arc-'))
  plugin = new ArchivePlugin()
})
afterEach(async () => {
  await plugin.dispose()
  await fs.rm(tmp, { recursive: true, force: true })
})

/** A tree with a nested folder, an EMPTY folder and a name with a space. */
async function makeTree(): Promise<string> {
  const tree = path.join(tmp, 'tree')
  await fs.mkdir(path.join(tree, 'sub', 'deep'), { recursive: true })
  await fs.mkdir(path.join(tree, 'empty'))
  await fs.mkdir(path.join(tree, 'with space'))
  await fs.writeFile(path.join(tree, 'a.txt'), 'hello\n')
  await fs.writeFile(path.join(tree, 'sub', 's.txt'), 'subfile\n')
  await fs.writeFile(path.join(tree, 'sub', 'deep', 'd.txt'), 'deep\n')
  await fs.writeFile(path.join(tree, 'with space', 'in space.txt'), 'sp\n')
  return tree
}

/** Pack the tree the way `tar czf x.tar.gz .` does: every member is "./name". */
async function dotTar(name = 'dot.tar.gz'): Promise<string> {
  const tree = await makeTree()
  const file = path.join(tmp, name)
  await tar.c({ file, cwd: tree, gzip: name.endsWith('gz') }, ['.'])
  return file
}

async function rawTarPaths(file: string): Promise<string[]> {
  const out: string[] = []
  await tar.list({ file, onentry: (e) => out.push(e.path) })
  return out.sort()
}

const names = (r: { entries: Array<{ name: string }> }): string[] => r.entries.map((e) => e.name).sort()

async function read(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) throw new Error('no stream')
  const chunks: Buffer[] = []
  for await (const c of stream as AsyncIterable<Buffer>) chunks.push(c)
  return Buffer.concat(chunks).toString('utf8')
}

describe('normalizeTarPath', () => {
  it('drops leading ./ and /, keeps the rest', () => {
    expect(normalizeTarPath('./a.txt')).toBe('a.txt')
    expect(normalizeTarPath('././sub/')).toBe('sub/')
    expect(normalizeTarPath('/abs/x')).toBe('abs/x')
    expect(normalizeTarPath('./')).toBe('')
    expect(normalizeTarPath('.')).toBe('')
    expect(normalizeTarPath('.hidden')).toBe('.hidden')
    expect(normalizeTarPath('a/./b')).toBe('a/./b')
  })
})

describe('tar made with `tar czf x.tar.gz .`', () => {
  it('lists its content at the root — no "." folder level', async () => {
    const file = await dotTar()
    expect((await rawTarPaths(file)).some((p) => p.startsWith('./'))).toBe(true) // fixture sanity
    const root = await plugin.readDirectory(`${file}::`)
    expect(names(root)).toEqual(['a.txt', 'empty', 'sub', 'with space'])
    expect(names(await plugin.readDirectory(`${file}::sub/`))).toEqual(['deep', 's.txt'])
    expect(names(await plugin.readDirectory(`${file}::empty/`))).toEqual([])
  })

  it('reads and extracts members addressed without the "./"', async () => {
    const file = await dotTar()
    expect(await read(await plugin.createReadStream(`${file}::sub/s.txt`))).toBe('subfile\n')
    expect(await plugin.exists(`${file}::a.txt`)).toBe(true)

    const out = path.join(tmp, 'out')
    const res = await plugin.executeOperation({
      op: 'copy',
      sourceEntries: [{ id: `${file}::sub/` } as never],
      destinationLocationId: out,
      destinationPluginId: 'local-filesystem'
    } as never)
    expect(res.success).toBe(true)
    expect(await fs.readFile(path.join(out, 'sub', 'deep', 'd.txt'), 'utf8')).toBe('deep\n')
    expect(fsSync.existsSync(path.join(out, 'a.txt'))).toBe(false) // only the asked subtree
  })
})

describe('writing into a tar keeps everything that was there', () => {
  it.each(['dot.tar.gz', 'plain.tar'])('%s: empty folders and all files survive a copy-in', async (name) => {
    const file = await dotTar(name)
    const res = await plugin.writeFromStream(`${file}::`, 'into.txt', Readable.from([Buffer.from('new')]))
    expect(res).toMatchObject({ success: true, bytesWritten: 3 })

    const root = await plugin.readDirectory(`${file}::`)
    expect(names(root)).toEqual(['a.txt', 'empty', 'into.txt', 'sub', 'with space'])
    expect(names(await plugin.readDirectory(`${file}::sub/`))).toEqual(['deep', 's.txt'])
    expect(await read(await plugin.createReadStream(`${file}::a.txt`))).toBe('hello\n')
    expect(await read(await plugin.createReadStream(`${file}::with space/in space.txt`))).toBe('sp\n')
    expect(await read(await plugin.createReadStream(`${file}::into.txt`))).toBe('new')
    // The empty directory is a real member of the rewritten archive.
    expect((await rawTarPaths(file)).map(normalizeTarPath)).toContain('empty/')
  })

  it('writes into a subfolder and leaves no temp files beside the archive', async () => {
    const file = await dotTar()
    const res = await plugin.writeFromStream(`${file}::sub/deep/`, 'n.txt', Readable.from([Buffer.from('x')]))
    expect(res.success).toBe(true)
    expect(names(await plugin.readDirectory(`${file}::sub/deep/`))).toEqual(['d.txt', 'n.txt'])
    expect((await fs.readdir(tmp)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('refuses — and leaves the archive byte-identical — when a faithful rewrite is impossible', async () => {
    const tree = await makeTree()
    await fs.link(path.join(tree, 'a.txt'), path.join(tree, 'hardlink.txt'))
    const file = path.join(tmp, 'links.tar')
    await tar.c({ file, cwd: tree }, ['.'])
    const before = await fs.readFile(file)
    expect((await (async () => { const t: string[] = []; await tar.list({ file, onentry: (e) => t.push(String(e.type)) }); return t })())).toContain('Link')

    const res = await plugin.writeFromStream(`${file}::`, 'into.txt', Readable.from([Buffer.from('new')]))
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/cannot be changed safely/i)
    expect(Buffer.compare(before, await fs.readFile(file))).toBe(0)
  })
})

describe('F7 inside an archive (createDirectory)', () => {
  async function zipOf(entries: Record<string, string>): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const yazl = require('yazl') as typeof import('yazl')
    const file = path.join(tmp, 'a.zip')
    const zip = new yazl.ZipFile()
    for (const [n, c] of Object.entries(entries)) {
      if (n.endsWith('/')) zip.addEmptyDirectory(n.slice(0, -1))
      else zip.addBuffer(Buffer.from(c), n)
    }
    zip.end()
    await new Promise<void>((resolve, reject) => {
      zip.outputStream.pipe(fsSync.createWriteStream(file)).on('finish', resolve).on('error', reject)
    })
    return file
  }
  const mkdir = (parentLocationId: string, name: string) =>
    plugin.executeOperation({ op: 'createDirectory', parentLocationId, name })

  it('is advertised and creates a folder at the zip root and in a subfolder', async () => {
    expect(plugin.getSupportedOperations()).toContain('createDirectory')
    const file = await zipOf({ 'a.txt': 'A', 'sub/s.txt': 'S', 'empty/': '' })

    expect(await mkdir(`${file}::`, 'newdir')).toEqual({ success: true })
    expect(await mkdir(`${file}::sub/`, 'inner')).toEqual({ success: true })
    expect(await mkdir(`${file}::sub`, 'noslash')).toEqual({ success: true })

    expect(names(await plugin.readDirectory(`${file}::`))).toEqual(['a.txt', 'empty', 'newdir', 'sub'])
    expect(names(await plugin.readDirectory(`${file}::sub/`))).toEqual(['inner', 'noslash', 's.txt'])
    expect(await read(await plugin.createReadStream(`${file}::a.txt`))).toBe('A') // nothing lost
    expect(await plugin.statEntry(`${file}::newdir/`)).toMatchObject({ isDirectory: true })
  })

  it('creates a folder in a tar and keeps the rest', async () => {
    const file = await dotTar()
    expect(await mkdir(`${file}::`, 'newdir')).toEqual({ success: true })
    expect(names(await plugin.readDirectory(`${file}::`))).toEqual(['a.txt', 'empty', 'newdir', 'sub', 'with space'])
  })

  it('says why it cannot: existing name, bad name, read-only format', async () => {
    const file = await zipOf({ 'a.txt': 'A', 'sub/s.txt': 'S' })
    const msg = async (p: string, n: string): Promise<string> => {
      const r = await mkdir(p, n)
      expect(r.success).toBe(false)
      return r.errors?.[0]?.message ?? ''
    }
    expect(await msg(`${file}::`, 'sub')).toMatch(/already exists/)
    expect(await msg(`${file}::`, 'a.txt')).toMatch(/file named "a\.txt" already exists/)
    expect(await msg(`${file}::`, '  ')).toMatch(/valid folder name/)
    expect(await msg(`${file}::`, '../up')).toMatch(/valid folder name/)
    expect(await msg(`archive:${file}::in/b.zip::`, 'x')).toMatch(/read-only/)
    expect(await msg(`${path.join(tmp, 'x.7z')}::`, 'x')).toMatch(/does not support creating folders/)
  })
})

describe('unsupportedArchiveKind (Enter on a .rar)', () => {
  it('names archive types the app cannot browse and stays quiet otherwise', () => {
    expect(unsupportedArchiveKind('/x/fake.rar')).toBe('RAR')
    expect(unsupportedArchiveKind('/x/DISK.ISO')).toBe('ISO')
    expect(unsupportedArchiveKind('/x/log.gz')).toBe('Gzip')
    for (const ok of ['a.zip', 'a.tar.gz', 'a.tgz', 'a.7z', 'a.tar.xz', 'note.txt', 'Makefile']) {
      expect(unsupportedArchiveKind(`/x/${ok}`), ok).toBeNull()
    }
  })
})
