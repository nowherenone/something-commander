/**
 * Local-filesystem enumerate on a real temp dir: symlink cycles terminate,
 * and an unreadable source fails the scan instead of "copying" nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs/promises'
import { LocalFilesystemPlugin } from '../main/plugins/local-filesystem'
import { PluginManager } from '../main/plugins/plugin-manager'
import { MemoryPlugin } from './helpers/memory-plugin'
import {
  bindWindowApi,
  makeEntry,
  resetOperationState,
  runOperation
} from './helpers/plugin-harness'

const posixOnly = process.platform === 'win32' ? it.skip : it
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
const unprivilegedPosix = process.platform === 'win32' || isRoot ? it.skip : it

describe('LocalFilesystemPlugin.enumerateFiles', () => {
  let tmp: string
  let plugin: LocalFilesystemPlugin
  const rels = (items: Array<{ relativePath: string; isDirectory: boolean }>): string[] =>
    items.map((i) => i.relativePath + (i.isDirectory ? '/' : '')).sort()

  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sc-enum-')))
    plugin = new LocalFilesystemPlugin()
  })

  afterEach(async () => {
    await fs.chmod(path.join(tmp, 'top', 'locked'), 0o755).catch(() => {})
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('lists a tree with sizes, relative paths and destination ids', async () => {
    await fs.mkdir(path.join(tmp, 'top', 'sub'), { recursive: true })
    await fs.mkdir(path.join(tmp, 'top', 'empty'))
    await fs.writeFile(path.join(tmp, 'top', 'a.txt'), 'aaa')
    await fs.writeFile(path.join(tmp, 'top', 'sub', 'b #1.txt'), 'bbbbb')

    const items = await plugin.enumerateFiles([path.join(tmp, 'top')], '/dest')
    expect(rels(items)).toEqual(['top/', 'top/a.txt', 'top/empty/', 'top/sub/', 'top/sub/b #1.txt'])
    const b = items.find((i) => i.relativePath === 'top/sub/b #1.txt')!
    expect(b).toMatchObject({ size: 5, destPath: '/dest/top/sub/b #1.txt', isDirectory: false })
  })

  it('builds destination ids for a remote destination without mangling them', async () => {
    await fs.mkdir(path.join(tmp, 'top'))
    await fs.writeFile(path.join(tmp, 'top', 'a.txt'), 'a')
    const sftp = await plugin.enumerateFiles([path.join(tmp, 'top')], 'user@host:22::/home/u')
    expect(sftp.map((i) => i.destPath)).toEqual([
      'user@host:22::/home/u/top',
      'user@host:22::/home/u/top/a.txt'
    ])
    const s3 = await plugin.enumerateFiles([path.join(tmp, 'top', 'a.txt')], 'conn::pre/fix/')
    expect(s3[0].destPath).toBe('conn::pre/fix/a.txt')
    const s3root = await plugin.enumerateFiles([path.join(tmp, 'top', 'a.txt')], 'conn::')
    expect(s3root[0].destPath).toBe('conn::a.txt')
  })

  posixOnly('terminates on a symlink cycle and still lists the real content once', async () => {
    await fs.mkdir(path.join(tmp, 'top', 'sub'), { recursive: true })
    await fs.writeFile(path.join(tmp, 'top', 'sub', 'f.txt'), 'f')
    await fs.symlink(path.join(tmp, 'top'), path.join(tmp, 'top', 'sub', 'loop')) // → ancestor
    await fs.symlink('.', path.join(tmp, 'top', 'self')) // → itself

    const items = await plugin.enumerateFiles([path.join(tmp, 'top')], '/dest')
    expect(rels(items)).toEqual(['top/', 'top/sub/', 'top/sub/f.txt'])
  })

  posixOnly('follows a directory symlink that is not a cycle', async () => {
    await fs.mkdir(path.join(tmp, 'elsewhere'))
    await fs.writeFile(path.join(tmp, 'elsewhere', 'x.txt'), 'x')
    await fs.mkdir(path.join(tmp, 'top'))
    await fs.symlink(path.join(tmp, 'elsewhere'), path.join(tmp, 'top', 'link'))
    await fs.symlink(path.join(tmp, 'elsewhere', 'x.txt'), path.join(tmp, 'top', 'file-link'))

    const items = await plugin.enumerateFiles([path.join(tmp, 'top')], '/dest')
    expect(rels(items)).toEqual(['top/', 'top/file-link', 'top/link/', 'top/link/x.txt'])
    expect(items.find((i) => i.relativePath === 'top/file-link')!.size).toBe(1)
  })

  posixOnly('lists a dangling symlink as a file so the copy step reports it', async () => {
    await fs.mkdir(path.join(tmp, 'top'))
    await fs.symlink(path.join(tmp, 'gone'), path.join(tmp, 'top', 'dangling'))
    const items = await plugin.enumerateFiles([path.join(tmp, 'top')], '/dest')
    expect(rels(items)).toEqual(['top/', 'top/dangling'])
  })

  it('rejects when a source does not exist', async () => {
    await expect(plugin.enumerateFiles([path.join(tmp, 'nope')], '/dest')).rejects.toThrow(/ENOENT/)
  })

  unprivilegedPosix('rejects when a folder inside the source cannot be read', async () => {
    await fs.mkdir(path.join(tmp, 'top', 'locked'), { recursive: true })
    await fs.writeFile(path.join(tmp, 'top', 'locked', 'secret.txt'), 's')
    await fs.writeFile(path.join(tmp, 'top', 'ok.txt'), 'ok')
    await fs.chmod(path.join(tmp, 'top', 'locked'), 0o000)

    await expect(plugin.enumerateFiles([path.join(tmp, 'top')], '/dest')).rejects.toThrow(
      /EACCES/
    )
  })

  it('an unreadable source makes the copy operation fail instead of reporting success', async () => {
    const manager = new PluginManager()
    manager.register(plugin)
    resetOperationState()
    bindWindowApi(manager)
    await fs.mkdir(path.join(tmp, 'dst'))

    const missing = path.join(tmp, 'vanished')
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: 'local-filesystem',
      sourceEntries: [makeEntry(missing, 'vanished', true)],
      destinationPluginId: 'local-filesystem',
      destinationLocationId: path.join(tmp, 'dst')
    })
    expect(op?.status).toBe('error')
    expect(op?.error).toMatch(/Failed to scan files/)
    expect(await fs.readdir(path.join(tmp, 'dst'))).toEqual([])
  })
})

describe('PluginManager generic enumerate (plugins without enumerateFiles)', () => {
  it('lists a single file as a file and a folder as a tree', async () => {
    const mem = new MemoryPlugin({ style: 'sftp', pluginId: 'third-party', withoutEnumerate: true })
    mem.seed('d/a.txt', 'aaa')
    mem.seed('d/sub/b.txt', 'bb')
    const manager = new PluginManager()
    manager.register(mem)

    expect(await manager.enumerateFiles('third-party', [mem.fileId('d/a.txt')], '/dest')).toEqual([
      { sourcePath: mem.fileId('d/a.txt'), destPath: '/dest/a.txt', size: 3, isDirectory: false, relativePath: 'a.txt' }
    ])

    const tree = await manager.enumerateFiles('third-party', [mem.dirId('d')], 'C:\\out')
    expect(tree.map((i) => [i.relativePath, i.isDirectory, i.destPath])).toEqual([
      ['d', true, 'C:\\out\\d'],
      ['d/sub', true, 'C:\\out\\d\\sub'],
      ['d/sub/b.txt', false, 'C:\\out\\d\\sub\\b.txt'],
      ['d/a.txt', false, 'C:\\out\\d\\a.txt']
    ])
  })
})
