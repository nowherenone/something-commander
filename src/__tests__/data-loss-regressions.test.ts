/**
 * Regression tests for data-loss bugs found in review. Each one drives real
 * plugins on real temp directories (and, where the bug was in the executor,
 * the real renderer service bound to a real PluginManager).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as path from 'path'
import * as fs from 'fs/promises'
import { Readable } from 'stream'
import { MemoryPlugin } from './helpers/memory-plugin'
import {
  bindWindowApi,
  createHarness,
  describeFailure,
  makeEntry,
  patternBytes,
  resetOperationState,
  runOperation,
  zipBuffer,
  type Harness
} from './helpers/plugin-harness'
import { SmbPlugin } from '../main/plugins/smb'
import type { BrowsePlugin, OperationRequest, OperationResult, PluginManifest } from '../shared/types'

const LOCAL = 'local-filesystem'
const SAME = /Source and destination are the same file/
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
const posixOnly = process.platform === 'win32' ? it.skip : it

let h: Harness
let tmp: string

beforeEach(async () => {
  resetOperationState()
  h = await createHarness()
  tmp = h.tmpDir
  bindWindowApi(h.manager)
})

afterEach(async () => {
  await h.dispose()
})

async function exists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false
  )
}

async function leftovers(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).filter((n) => n.includes('.sc-part-') || n.startsWith('.sc-extract-'))
}

/** Minimal third-party plugin shell. */
function shellPlugin(id: string, over: Partial<BrowsePlugin> & { manifest?: Partial<PluginManifest> } = {}): BrowsePlugin {
  const { manifest, ...rest } = over
  return {
    manifest: { id, displayName: id, version: '0', iconHint: 'x', schemes: [], ...manifest },
    initialize: async () => true,
    dispose: async () => {},
    readDirectory: async () => ({ entries: [], location: '', parentId: null }),
    resolveLocation: async () => null,
    getSupportedOperations: () => [],
    executeOperation: async () => ({ success: true }),
    ...rest
  }
}

// ─── 1. copy / move onto itself through an alias ─────────────────────────────

describe('copy / move onto itself through an aliased path', () => {
  let real: string
  let alias: string

  beforeEach(async () => {
    real = path.join(tmp, 'real')
    alias = path.join(tmp, 'alias')
    await fs.mkdir(path.join(real, 'proj', 'sub', 'empty'), { recursive: true })
    await fs.writeFile(path.join(real, 'proj', 'a.txt'), 'AAA')
    await fs.writeFile(path.join(real, 'proj', 'sub', 'b.txt'), 'BBB')
    await fs.writeFile(path.join(real, 'solo.txt'), 'SOLO')
    await fs.symlink(real, alias, 'dir')
  })

  const assertIntact = async (): Promise<void> => {
    expect(await fs.readFile(path.join(real, 'proj', 'a.txt'), 'utf8')).toBe('AAA')
    expect(await fs.readFile(path.join(real, 'proj', 'sub', 'b.txt'), 'utf8')).toBe('BBB')
    expect(await exists(path.join(real, 'proj', 'sub', 'empty'))).toBe(true)
    expect(await fs.readFile(path.join(real, 'solo.txt'), 'utf8')).toBe('SOLO')
    expect(await leftovers(path.join(real, 'proj'))).toEqual([])
  }

  it('MOVE of a folder into a symlink of its own parent loses nothing', async () => {
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(path.join(real, 'proj'), 'proj', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: alias
    })
    await assertIntact()
    expect(op, 'the operation must report failures').toBeDefined()
    expect(describeFailure(op)).toMatch(SAME)
  })

  it('COPY of a folder into a symlink of its own parent leaves every file untouched', async () => {
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(path.join(real, 'proj'), 'proj', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: alias
    })
    await assertIntact()
    expect(describeFailure(op)).toMatch(SAME)
  })

  it('MOVE of a single file onto itself via the alias (rename path) is a reported no-op', async () => {
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(path.join(real, 'solo.txt'), 'solo.txt', false, 4)],
      destinationPluginId: LOCAL,
      destinationLocationId: alias
    })
    await assertIntact()
    expect(describeFailure(op)).toMatch(SAME)
  })

  it('streamCopyFile refuses the same file without touching it', async () => {
    const src = path.join(real, 'solo.txt')
    const before = await fs.stat(src)
    const res = await h.manager.streamCopyFile(LOCAL, src, LOCAL, alias, 'solo.txt')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(SAME)
    const after = await fs.stat(src)
    expect(after.ino).toBe(before.ino)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    await assertIntact()
  })

  it('streamCopyFile refuses a destination that is a symlink to the source', async () => {
    const src = path.join(real, 'solo.txt')
    await fs.symlink(src, path.join(tmp, 'solo-link.txt'))
    const res = await h.manager.streamCopyFile(LOCAL, src, LOCAL, tmp, 'solo-link.txt')
    expect(res).toMatchObject({ success: false })
    expect(res.error).toMatch(SAME)
    expect(await fs.readFile(src, 'utf8')).toBe('SOLO')
  })

  it("the local plugin's move / rename ops refuse to rename a path onto itself", async () => {
    const src = path.join(real, 'solo.txt')
    const moved = await h.local.executeOperation({
      op: 'move',
      sourceEntries: [makeEntry(src, 'solo.txt')],
      destinationLocationId: alias,
      destinationPluginId: LOCAL
    })
    expect(moved.success).toBe(false)
    expect(moved.errors?.[0]?.message).toMatch(SAME)

    // link.txt -> solo.txt ; renaming the link to "solo.txt" would replace the
    // data with a link pointing at itself.
    const link = path.join(real, 'link.txt')
    await fs.symlink(src, link)
    const renamed = await h.local.executeOperation({
      op: 'rename',
      entry: makeEntry(link, 'link.txt'),
      newName: 'solo.txt'
    })
    expect(renamed.success).toBe(false)
    expect(renamed.errors?.[0]?.message).toMatch(SAME)
    expect((await fs.lstat(src)).isSymbolicLink()).toBe(false)
    expect(await fs.readFile(src, 'utf8')).toBe('SOLO')
  })

  it('a normal same-directory rename still works', async () => {
    const src = path.join(real, 'solo.txt')
    const res = await h.local.executeOperation({ op: 'rename', entry: makeEntry(src, 'solo.txt'), newName: 'other.txt' })
    expect(res.success).toBe(true)
    expect(await fs.readFile(path.join(real, 'other.txt'), 'utf8')).toBe('SOLO')
  })
})

// ─── 2. archive → local extraction under a new name ──────────────────────────

describe('archive member extracted to local disk under a new name', () => {
  let zipPath: string
  let dest: string
  const BIG = patternBytes(3 * 1024 * 1024, 5)

  beforeEach(async () => {
    zipPath = path.join(tmp, 'pack.zip')
    dest = path.join(tmp, 'out')
    await fs.mkdir(dest)
    await fs.writeFile(zipPath, await zipBuffer({ 'dir/data.txt': 'FROM ZIP', 'big.bin': BIG }))
  })

  it("does not overwrite the user's existing file that has the member's original name", async () => {
    await fs.writeFile(path.join(dest, 'data.txt'), 'USER FILE')
    const res = await h.archive.extractToLocal(`${zipPath}::dir/data.txt`, dest, 'renamed.txt')
    expect(res).toMatchObject({ success: true, bytesWritten: 8 })
    expect(await fs.readFile(path.join(dest, 'data.txt'), 'utf8')).toBe('USER FILE')
    expect(await fs.readFile(path.join(dest, 'renamed.txt'), 'utf8')).toBe('FROM ZIP')
    expect((await fs.readdir(dest)).sort()).toEqual(['data.txt', 'renamed.txt'])
  })

  it('the same through the service (copy with a new name)', async () => {
    await fs.writeFile(path.join(dest, 'data.txt'), 'USER FILE')
    const op = await runOperation({
      type: 'copy',
      sourcePluginId: 'archive',
      sourceEntries: [makeEntry(`${zipPath}::dir/data.txt`, 'data.txt', false, 8)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest,
      destinationFileName: 'renamed.txt'
    })
    expect(describeFailure(op)).toBe('')
    expect(await fs.readFile(path.join(dest, 'data.txt'), 'utf8')).toBe('USER FILE')
    expect(await fs.readFile(path.join(dest, 'renamed.txt'), 'utf8')).toBe('FROM ZIP')
  })

  it('a cancelled extract keeps the pre-existing destination and leaves no temp behind', async () => {
    await fs.writeFile(path.join(dest, 'big.bin'), 'OLD CONTENT')
    await fs.writeFile(path.join(dest, 'renamed.bin'), 'OLD RENAMED')
    for (const name of ['big.bin', 'renamed.bin']) {
      const controller = new AbortController()
      const res = await h.archive.extractToLocal(
        `${zipPath}::big.bin`,
        dest,
        name,
        () => controller.abort(),
        controller.signal
      )
      expect(res).toMatchObject({ success: false, error: 'Cancelled' })
    }
    expect(await fs.readFile(path.join(dest, 'big.bin'), 'utf8')).toBe('OLD CONTENT')
    expect(await fs.readFile(path.join(dest, 'renamed.bin'), 'utf8')).toBe('OLD RENAMED')
    expect((await fs.readdir(dest)).sort()).toEqual(['big.bin', 'renamed.bin'])
  })

  it('a failed extract (missing member) keeps the pre-existing destination', async () => {
    await fs.writeFile(path.join(dest, 'keep.txt'), 'KEEP')
    const res = await h.archive.extractToLocal(`${zipPath}::nope.txt`, dest, 'keep.txt')
    expect(res.success).toBe(false)
    expect(await fs.readFile(path.join(dest, 'keep.txt'), 'utf8')).toBe('KEEP')
    expect(await fs.readdir(dest)).toEqual(['keep.txt'])
  })

  it('overwrites an existing destination only by a complete file', async () => {
    await fs.writeFile(path.join(dest, 'big.bin'), 'OLD')
    const res = await h.archive.extractToLocal(`${zipPath}::big.bin`, dest, 'big.bin')
    expect(res).toMatchObject({ success: true, bytesWritten: BIG.length })
    expect((await fs.readFile(path.join(dest, 'big.bin'))).equals(BIG)).toBe(true)
    expect(await fs.readdir(dest)).toEqual(['big.bin'])
  })
})

// ─── 3. moving a folder that contains a directory symlink ────────────────────

describe('moving a folder that contains a directory symlink', () => {
  let src: string
  let target: string

  beforeEach(async () => {
    src = path.join(tmp, 'src', 'folder')
    target = path.join(tmp, 'elsewhere', 'target')
    await fs.mkdir(src, { recursive: true })
    await fs.mkdir(target, { recursive: true })
    await fs.writeFile(path.join(src, 'a.txt'), 'A')
    await fs.writeFile(path.join(target, 'keep.txt'), 'KEEP ME')
    await fs.symlink(target, path.join(src, 'link'), 'dir')
  })

  it('enumerate for a move lists the link as one item; for a copy it follows it', async () => {
    const forMove = await h.local.enumerateFiles([src], '/dest', { operation: 'move' })
    expect(forMove.map((i) => i.relativePath).sort()).toEqual(['folder', 'folder/a.txt', 'folder/link'])
    expect(forMove.find((i) => i.relativePath === 'folder/link')).toMatchObject({
      isDirectory: false,
      isSymlink: true
    })
    const forCopy = await h.local.enumerateFiles([src], '/dest', { operation: 'copy' })
    expect(forCopy.map((i) => i.relativePath)).toContain('folder/link/keep.txt')
    // backward compatible: no options = copy semantics
    const legacy = await h.local.enumerateFiles([src], '/dest')
    expect(legacy.map((i) => i.relativePath)).toContain('folder/link/keep.txt')
  })

  it("local → local (merge path): the link is recreated and its target's files survive", async () => {
    const dest = path.join(tmp, 'dest')
    // an existing destination folder forces the per-file (merge) path
    await fs.mkdir(path.join(dest, 'folder'), { recursive: true })
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(src, 'folder', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest
    })
    expect(describeFailure(op)).toBe('')
    expect(await fs.readFile(path.join(target, 'keep.txt'), 'utf8')).toBe('KEEP ME')
    expect(await fs.readFile(path.join(dest, 'folder', 'a.txt'), 'utf8')).toBe('A')
    expect((await fs.lstat(path.join(dest, 'folder', 'link'))).isSymbolicLink()).toBe(true)
    expect(await fs.readlink(path.join(dest, 'folder', 'link'))).toBe(target)
    expect(await exists(src)).toBe(false)
  })

  it('local → network drive: the link is reported and kept, its target is untouched', async () => {
    const sftp = new MemoryPlugin({ style: 'sftp' })
    h.manager.register(sftp)
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(src, 'folder', true)],
      destinationPluginId: 'sftp',
      destinationLocationId: sftp.root
    })
    expect(await fs.readFile(path.join(target, 'keep.txt'), 'utf8')).toBe('KEEP ME')
    expect((await fs.lstat(path.join(src, 'link'))).isSymbolicLink()).toBe(true)
    expect(await exists(path.join(src, 'a.txt'))).toBe(false) // the regular file did move
    expect(await h.manager.exists('sftp', sftp.fileId('folder/a.txt'))).toBe(true)
    expect(describeFailure(op)).toMatch(/Symbolic link was not moved/)
  })
})

// ─── 4. source read error mid-file ───────────────────────────────────────────

describe('source read error mid-file', () => {
  const failingSource = (id: string, closeOnly = false): BrowsePlugin =>
    shellPlugin(id, {
      createReadStream: async () => {
        let sent = 0
        return new Readable({
          read() {
            if (sent++ < 3) {
              this.push(Buffer.alloc(64 * 1024, 7))
              return
            }
            setTimeout(() => this.destroy(closeOnly ? undefined : new Error('EIO: read failed')), 5)
          }
        })
      }
    })

  it('resolves with success:false and leaves no partial file', async () => {
    h.manager.register(failingSource('flaky'))
    const dest = path.join(tmp, 'out')
    await fs.mkdir(dest)
    const res = await h.manager.streamCopyFile('flaky', 'x', LOCAL, dest, 'new.bin')
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/EIO/)
    expect(await fs.readdir(dest)).toEqual([])
  }, 4000)

  it('keeps an existing destination and its temp file is discarded', async () => {
    h.manager.register(failingSource('flaky'))
    const dest = path.join(tmp, 'out')
    await fs.mkdir(dest)
    await fs.writeFile(path.join(dest, 'old.bin'), 'OLD')
    const res = await h.manager.streamCopyFile('flaky', 'x', LOCAL, dest, 'old.bin')
    expect(res.success).toBe(false)
    expect(await fs.readFile(path.join(dest, 'old.bin'), 'utf8')).toBe('OLD')
    expect(await fs.readdir(dest)).toEqual(['old.bin'])
  }, 4000)

  it('a source that closes without ending is a failure too, not a hang', async () => {
    h.manager.register(failingSource('closer', true))
    const dest = path.join(tmp, 'out')
    await fs.mkdir(dest)
    const res = await h.manager.streamCopyFile('closer', 'x', LOCAL, dest, 'new.bin')
    expect(res.success).toBe(false)
    expect(await fs.readdir(dest)).toEqual([])
  }, 4000)

  it('a move through the service keeps going and never deletes the unread source', async () => {
    const deleted: string[] = []
    const flaky = failingSource('flaky')
    flaky.statEntry = async () => ({ size: 1024 * 1024, modifiedAt: 0, isDirectory: false })
    flaky.executeOperation = async (op: OperationRequest): Promise<OperationResult> => {
      if (op.op === 'delete') deleted.push(...op.entries.map((e) => e.id))
      return { success: true }
    }
    h.manager.register(flaky)
    const dest = path.join(tmp, 'out')
    await fs.mkdir(dest)
    const op = await runOperation({
      type: 'move',
      sourcePluginId: 'flaky',
      sourceEntries: [makeEntry('x', 'x', false, 1024 * 1024)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest
    })
    expect(op?.status).toBe('error')
    expect(deleted).toEqual([])
    expect(await fs.readdir(dest)).toEqual([])
  }, 6000)
})

// ─── 5. relative paths from a source ─────────────────────────────────────────

describe('relative paths coming from a source', () => {
  posixOnly('a file literally named "a\\b.txt" is copied as ONE file to a POSIX folder', async () => {
    const src = path.join(tmp, 'src')
    const dest = path.join(tmp, 'dest')
    await fs.mkdir(src)
    await fs.mkdir(dest)
    await fs.writeFile(path.join(src, 'a\\b.txt'), 'BACKSLASH')
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(src, 'src', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest
    })
    // dest/src does not exist → plain rename; force the per-file path as well:
    expect(describeFailure(op)).toBe('')
    expect(await fs.readdir(path.join(dest, 'src'))).toEqual(['a\\b.txt'])

    const dest2 = path.join(tmp, 'dest2')
    await fs.mkdir(path.join(dest2, 'src'), { recursive: true })
    const op2 = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(path.join(dest, 'src'), 'src', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest2
    })
    expect(describeFailure(op2)).toBe('')
    expect(await fs.readdir(path.join(dest2, 'src'))).toEqual(['a\\b.txt'])
    expect(await fs.readFile(path.join(dest2, 'src', 'a\\b.txt'), 'utf8')).toBe('BACKSLASH')
  })

  posixOnly('…and fails just that file on a destination that cannot represent it (source kept)', async () => {
    const smb = new MemoryPlugin({ style: 'smb' })
    h.manager.register(smb)
    const src = path.join(tmp, 'src')
    await fs.mkdir(src)
    await fs.writeFile(path.join(src, 'a\\b.txt'), 'BACKSLASH')
    await fs.writeFile(path.join(src, 'ok.txt'), 'OK')
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(src, 'src', true)],
      destinationPluginId: 'smb',
      destinationLocationId: smb.root
    })
    expect(describeFailure(op)).toMatch(/backslash/)
    expect(await fs.readFile(path.join(src, 'a\\b.txt'), 'utf8')).toBe('BACKSLASH')
    expect(await exists(path.join(src, 'ok.txt'))).toBe(false)
    expect(await h.manager.exists('smb', smb.fileId('src/ok.txt'))).toBe(true)
    expect(await h.manager.exists('smb', smb.fileId('src/a/b.txt'))).toBe(false)
  })

  it('a ".." relative path from a source cannot escape the destination, and its source is kept', async () => {
    const deleted: string[] = []
    const evil = shellPlugin('evil', {
      enumerateFiles: async (_ids, destDir) => [
        { sourcePath: 'e1', destPath: `${destDir}/n/../../escaped.txt`, size: 3, isDirectory: false, relativePath: 'n/../../escaped.txt' },
        { sourcePath: 'e2', destPath: `${destDir}/fine.txt`, size: 3, isDirectory: false, relativePath: 'fine.txt' }
      ],
      createReadStream: async () => Readable.from([Buffer.from('abc')]),
      executeOperation: async (op: OperationRequest): Promise<OperationResult> => {
        if (op.op === 'delete') deleted.push(...op.entries.map((e) => e.id))
        return { success: true }
      }
    })
    h.manager.register(evil)
    const dest = path.join(tmp, 'deep', 'dest')
    await fs.mkdir(dest, { recursive: true })
    const op = await runOperation({
      type: 'move',
      sourcePluginId: 'evil',
      sourceEntries: [makeEntry('e', 'e', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest
    })
    expect(describeFailure(op)).toMatch(/not allowed/)
    expect(await fs.readdir(dest)).toEqual(['fine.txt'])
    expect(await exists(path.join(tmp, 'deep', 'escaped.txt'))).toBe(false)
    expect(await exists(path.join(tmp, 'escaped.txt'))).toBe(false)
    expect(deleted).toEqual(['e2'])
  })
})

// ─── 6. temp-and-rename overwrite in local writeFromStream ───────────────────

describe('local writeFromStream overwrite', () => {
  const stream = (text: string): Readable => Readable.from([Buffer.from(text)])

  it('writes through a symlink destination instead of replacing the link', async () => {
    const targetDir = path.join(tmp, 'store')
    await fs.mkdir(targetDir)
    const target = path.join(targetDir, 'real.txt')
    await fs.writeFile(target, 'OLD')
    await fs.symlink(target, path.join(tmp, 'link.txt'))
    const res = await h.local.writeFromStream(tmp, 'link.txt', stream('NEW DATA'))
    expect(res).toMatchObject({ success: true, bytesWritten: 8 })
    expect((await fs.lstat(path.join(tmp, 'link.txt'))).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(target, 'utf8')).toBe('NEW DATA')
    expect(await leftovers(targetDir)).toEqual([])
    expect(await leftovers(tmp)).toEqual([])
  })

  posixOnly("keeps the replaced file's mode", async () => {
    const file = path.join(tmp, 'script.sh')
    await fs.writeFile(file, 'old')
    await fs.chmod(file, 0o750)
    const res = await h.local.writeFromStream(tmp, 'script.sh', stream('new'))
    expect(res.success).toBe(true)
    expect((await fs.stat(file)).mode & 0o777).toBe(0o750)
    expect(await fs.readFile(file, 'utf8')).toBe('new')
  })

  ;(isRoot ? it.skip : posixOnly)('refuses to replace a read-only destination', async () => {
    const file = path.join(tmp, 'locked.txt')
    await fs.writeFile(file, 'LOCKED')
    await fs.chmod(file, 0o444)
    const res = await h.local.writeFromStream(tmp, 'locked.txt', stream('new'))
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/EACCES/)
    expect(await fs.readFile(file, 'utf8')).toBe('LOCKED')
    expect((await fs.stat(file)).mode & 0o777).toBe(0o444)
    expect(await leftovers(tmp)).toEqual([])
  })

  it('leaves no .sc-part file and keeps the original when the source fails mid-write', async () => {
    const file = path.join(tmp, 'doc.txt')
    await fs.writeFile(file, 'ORIGINAL')
    let n = 0
    const failing = new Readable({
      read() {
        if (n++ < 2) this.push(Buffer.alloc(32 * 1024, 1))
        else setTimeout(() => this.destroy(new Error('boom')), 5)
      }
    })
    const res = await h.local.writeFromStream(tmp, 'doc.txt', failing)
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/boom/)
    expect(await fs.readFile(file, 'utf8')).toBe('ORIGINAL')
    expect(await leftovers(tmp)).toEqual([])
  })

  it('fails (and cleans up) for a source that was already destroyed', async () => {
    const dead = new Readable({ read() {} })
    dead.on('error', () => {})
    dead.destroy(new Error('gone'))
    await new Promise((r) => setImmediate(r))
    const res = await h.local.writeFromStream(tmp, 'never.txt', dead)
    expect(res.success).toBe(false)
    expect(await exists(path.join(tmp, 'never.txt'))).toBe(false)
  }, 3000)

  it('still replaces an existing file atomically on success', async () => {
    const file = path.join(tmp, 'doc.txt')
    await fs.writeFile(file, 'ORIGINAL')
    const res = await h.local.writeFromStream(tmp, 'doc.txt', stream('REPLACED'))
    expect(res).toMatchObject({ success: true, bytesWritten: 8 })
    expect(await fs.readFile(file, 'utf8')).toBe('REPLACED')
    expect(await leftovers(tmp)).toEqual([])
  })
})

// ─── 7. directory creation / cleanup results ─────────────────────────────────

describe('directory results during a move', () => {
  it('a destination folder that cannot be created keeps the (empty) source folder', async () => {
    // A drive that refuses to create "empty".
    class NoMkdir extends MemoryPlugin {
      async executeOperation(op: OperationRequest): Promise<OperationResult> {
        if (op.op === 'createDirectory' && op.name === 'empty') {
          return { success: false, errors: [{ entryId: '', message: 'EACCES: mkdir denied' }] }
        }
        return super.executeOperation(op)
      }
    }
    const sftp = new NoMkdir({ style: 'sftp' })
    h.manager.register(sftp)
    const top = path.join(tmp, 'top')
    await fs.mkdir(path.join(top, 'empty'), { recursive: true })
    await fs.writeFile(path.join(top, 'a.txt'), 'A')
    const op = await runOperation({
      type: 'move',
      sourcePluginId: LOCAL,
      sourceEntries: [makeEntry(top, 'top', true)],
      destinationPluginId: 'sftp',
      destinationLocationId: sftp.root
    })
    expect(describeFailure(op)).toMatch(/Could not create the destination folder.*mkdir denied/)
    expect(await exists(path.join(top, 'empty'))).toBe(true)
    expect(await exists(top)).toBe(true)
    expect(await exists(path.join(top, 'a.txt'))).toBe(false)
    expect(await h.manager.exists('sftp', sftp.fileId('top/a.txt'))).toBe(true)
  })

  it('a source folder that could not be removed is reported', async () => {
    class StickyDirs extends MemoryPlugin {
      async executeOperation(op: OperationRequest): Promise<OperationResult> {
        if (op.op === 'delete' && op.entries[0]?.isContainer) {
          return { success: false, errors: [{ entryId: '', message: 'EBUSY: folder in use' }] }
        }
        return super.executeOperation(op)
      }
    }
    const sftp = new StickyDirs({ style: 'sftp' })
    h.manager.register(sftp)
    await sftp.writeFromStream(sftp.root, 'placeholder', Readable.from([Buffer.from('x')]))
    await sftp.executeOperation({ op: 'createDirectory', parentLocationId: sftp.root, name: 'd' })
    await sftp.writeFromStream(sftp.dirId('d'), 'f.txt', Readable.from([Buffer.from('F')]))
    const dest = path.join(tmp, 'dest')
    await fs.mkdir(dest)
    const op = await runOperation({
      type: 'move',
      sourcePluginId: 'sftp',
      sourceEntries: [makeEntry(sftp.dirId('d'), 'd', true)],
      destinationPluginId: LOCAL,
      destinationLocationId: dest
    })
    expect(await fs.readFile(path.join(dest, 'd', 'f.txt'), 'utf8')).toBe('F')
    expect(describeFailure(op)).toMatch(/source folder could not be removed.*EBUSY/)
  })

  it('SMB delete with onlyIfEmpty lists first and leaves a non-empty folder', async () => {
    const removed: string[] = []
    const listings: Record<string, Array<{ filename: string }>> = {
      full: [{ filename: '.' }, { filename: '..' }, { filename: 'child.txt' }],
      empty: [{ filename: '.' }, { filename: '..' }]
    }
    const tree = {
      readDirectory: async (p?: string) => listings[p || ''] ?? [],
      removeDirectory: async (p: string) => {
        removed.push(p)
      },
      removeFile: async () => {}
    }
    const smb = new SmbPlugin()
    ;(smb as unknown as { getOrOpenTree: () => Promise<typeof tree> }).getOrOpenTree = async () => tree
    const res = await smb.executeOperation({
      op: 'delete',
      onlyIfEmpty: true,
      entries: [makeEntry('u@h/share/full', 'full', true), makeEntry('u@h/share/empty', 'empty', true)]
    })
    expect(res.success).toBe(true)
    expect(removed).toEqual(['empty'])

    // without the flag the delete is unconditional, as before
    await smb.executeOperation({ op: 'delete', entries: [makeEntry('u@h/share/full', 'full', true)] })
    expect(removed).toEqual(['empty', 'full'])
  })

  it('PluginManager guards onlyIfEmpty for external plugins that do not declare support', async () => {
    const calls: string[][] = []
    const make = (id: string, declares: boolean): BrowsePlugin =>
      shellPlugin(id, {
        manifest: declares ? { supportsDeleteOnlyIfEmpty: true } : {},
        readDirectory: async (loc) => {
          if (loc === 'broken') throw new Error('listing failed')
          return {
            entries: loc === 'full' ? [makeEntry('full/x', 'x')] : [],
            location: String(loc),
            parentId: null
          }
        },
        // a delete that is always recursive and ignores onlyIfEmpty
        executeOperation: async (op: OperationRequest): Promise<OperationResult> => {
          if (op.op === 'delete') calls.push(op.entries.map((e) => e.id))
          return { success: true }
        }
      })
    h.manager.register(make('ext', false))
    h.manager.register(make('ext-declares', true))
    const entries = [makeEntry('full', 'full', true), makeEntry('empty', 'empty', true), makeEntry('broken', 'broken', true)]

    const res = await h.manager.executeOperation('ext', { op: 'delete', onlyIfEmpty: true, entries })
    expect(calls).toEqual([['empty']])
    expect(res.success).toBe(false)
    expect(res.errors?.[0]).toMatchObject({ entryId: 'broken' })

    calls.length = 0
    await h.manager.executeOperation('ext', { op: 'delete', entries })
    expect(calls).toEqual([['full', 'empty', 'broken']])

    calls.length = 0
    await h.manager.executeOperation('ext-declares', { op: 'delete', onlyIfEmpty: true, entries })
    expect(calls).toEqual([['full', 'empty', 'broken']])
  })
})
