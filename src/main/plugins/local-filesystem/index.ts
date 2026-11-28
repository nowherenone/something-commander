import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as path from 'path'
import * as os from 'os'
import { exec } from 'child_process'
import type {
  BrowsePlugin,
  EnumerateOptions,
  EnumeratedItem,
  PluginManifest,
  ReadDirectoryResult,
  Entry,
  PluginOperation,
  OperationRequest,
  OperationResult
} from '@shared/types'
import {
  makeDirectoryEntry,
  makeFileEntry,
  iconHintForExtension,
  getExtension
} from '../base-plugin'
import { isExecutableFile } from '@shared/executable'
import { joinDestIdOrEmpty } from '@shared/location-id'
import {
  SAME_FILE_ERROR,
  localFileId,
  resolveOverwriteTarget,
  sameLocalFile,
  tempSiblingPath
} from './safe-write'

export class LocalFilesystemPlugin implements BrowsePlugin {
  readonly manifest: PluginManifest = {
    id: 'local-filesystem',
    displayName: 'Local Filesystem',
    version: '1.0.0',
    iconHint: 'hard-drive',
    schemes: ['file']
  }

  /** Sends a path to the OS trash. Injected by main (Electron's shell). */
  private readonly trashItem?: (path: string) => Promise<void>

  constructor(opts: { trashItem?: (path: string) => Promise<void> } = {}) {
    this.trashItem = opts.trashItem
  }

  async initialize(): Promise<boolean> {
    return true
  }

  async dispose(): Promise<void> {
    // nothing to clean up
  }

  async readDirectory(locationId: string | null): Promise<ReadDirectoryResult> {
    if (locationId === null) {
      return this.listRoots()
    }

    const normalizedPath = path.resolve(locationId)
    const dirents = await fs.readdir(normalizedPath, { withFileTypes: true })

    // Stat all entries in parallel instead of sequentially
    const results = await Promise.allSettled(
      dirents.map((dirent) => this.direntToEntry(normalizedPath, dirent))
    )
    const entries: Entry[] = results
      .filter((r): r is PromiseFulfilledResult<Entry> => r.status === 'fulfilled')
      .map((r) => r.value)

    const parentDir = path.dirname(normalizedPath)
    const parentId = parentDir !== normalizedPath ? parentDir : null

    return {
      entries,
      location: normalizedPath,
      parentId
    }
  }

  async resolveLocation(input: string): Promise<string | null> {
    try {
      const resolved = path.resolve(input)
      await fs.access(resolved)
      return resolved
    } catch {
      return null
    }
  }

  getSupportedOperations(): PluginOperation[] {
    return ['copy', 'move', 'delete', 'rename', 'createDirectory']
  }

  async enumerateFiles(
    entryIds: string[],
    destDir: string,
    options?: EnumerateOptions
  ): Promise<EnumeratedItem[]> {
    const result: EnumeratedItem[] = []
    // A MOVE deletes what it enumerated. Descending into a directory symlink
    // would list — and later delete — the files of the link's TARGET, so for
    // a move a symlink is always one item (`isSymlink`), never a subtree.
    const isMove = options?.operation === 'move'

    /**
     * `ancestors` holds the realpaths of the directories currently being
     * walked. For a copy, directory symlinks are followed (their content is
     * copied), but a link that resolves to one of its own ancestors is a
     * cycle and is not descended into — it would otherwise recurse until the
     * stack overflows.
     */
    const walk = async (
      srcPath: string,
      _destBase: string,
      relBase: string,
      ancestors: ReadonlySet<string>
    ): Promise<void> => {
      const name = path.basename(srcPath)
      // Always `/`-separated, whatever the host separator is.
      const relativePath = relBase ? `${relBase}/${name}` : name
      const destPath = joinDestIdOrEmpty(destDir, relativePath)

      const lst = await fs.lstat(srcPath)
      let stat = lst
      if (lst.isSymbolicLink()) {
        try {
          stat = await fs.stat(srcPath)
        } catch {
          // Dangling link: list it as a file so the copy step reports it as a
          // per-file failure instead of it silently vanishing. (A move
          // relocates the link itself.)
          result.push({
            sourcePath: srcPath,
            destPath,
            size: 0,
            isDirectory: false,
            relativePath,
            ...(isMove ? { isSymlink: true } : {})
          })
          return
        }
        if (isMove && stat.isDirectory()) {
          result.push({ sourcePath: srcPath, destPath, size: 0, isDirectory: false, relativePath, isSymlink: true })
          return
        }
      }

      if (!stat.isDirectory()) {
        result.push({ sourcePath: srcPath, destPath, size: stat.size, isDirectory: false, relativePath })
        return
      }

      const real = await fs.realpath(srcPath)
      if (ancestors.has(real)) return // symlink cycle

      result.push({ sourcePath: srcPath, destPath, size: 0, isDirectory: true, relativePath })
      const children = await fs.readdir(srcPath)
      const nextAncestors = new Set(ancestors).add(real)
      for (const child of children) {
        await walk(path.join(srcPath, child), destPath, relativePath, nextAncestors)
      }
    }

    // An unreadable source must fail the scan: swallowing the error here made
    // a copy/move report success with nothing (or only part) transferred.
    for (const srcPath of entryIds) {
      try {
        await walk(srcPath, destDir, '', new Set())
      } catch (err) {
        const e = err as NodeJS.ErrnoException
        const where = e.path && e.path !== srcPath ? ` (${e.path})` : ''
        throw new Error(`Cannot read "${srcPath}"${where}: ${e.code || e.message || String(err)}`)
      }
    }

    return result
  }

  async executeOperation(op: OperationRequest): Promise<OperationResult> {
    try {
      switch (op.op) {
        case 'createDirectory':
          await fs.mkdir(path.join(op.parentLocationId, op.name), { recursive: true })
          return { success: true }

        case 'rename': {
          const dir = path.dirname(op.entry.id)
          const target = path.join(dir, op.newName)
          if (target !== op.entry.id && (await sameLocalFile(op.entry.id, target))) {
            // Same file under another name. The only legitimate case is a
            // case-only rename of one directory entry on a case-insensitive
            // volume; anything else (a symlink to the entry, an alias) would
            // replace the data with a link to itself.
            if (!(await this.isCaseOnlyRename(op.entry.id, target))) {
              throw new Error(SAME_FILE_ERROR)
            }
          }
          await fs.rename(op.entry.id, target)
          return { success: true }
        }

        case 'delete': {
          const errors: Array<{ entryId: string; message: string }> = []
          for (const entry of op.entries) {
            try {
              if (op.onlyIfEmpty) {
                // Post-move cleanup: never recursive. A folder that still
                // holds something simply stays.
                try {
                  await fs.rmdir(entry.id)
                } catch (err) {
                  const code = (err as NodeJS.ErrnoException).code
                  if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') throw err
                }
              } else if (op.toTrash) {
                if (!this.trashItem) throw new Error('Trash is not available')
                await this.trashItem(entry.id)
              } else {
                await fs.rm(entry.id, { recursive: true })
              }
            } catch (err) {
              errors.push({ entryId: entry.id, message: String(err) })
            }
          }
          return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
        }

        case 'copy': {
          const errors: Array<{ entryId: string; message: string }> = []
          for (const entry of op.sourceEntries) {
            try {
              const destPath = path.join(op.destinationLocationId, entry.name)
              if (await sameLocalFile(entry.id, destPath)) throw new Error(SAME_FILE_ERROR)
              if (entry.isContainer) {
                await this.copyDir(entry.id, destPath)
              } else {
                await fs.copyFile(entry.id, destPath)
              }
            } catch (err) {
              errors.push({ entryId: entry.id, message: String(err) })
            }
          }
          return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
        }

        case 'move': {
          const errors: Array<{ entryId: string; message: string }> = []
          for (const entry of op.sourceEntries) {
            try {
              const destPath = path.join(op.destinationLocationId, entry.name)
              // The destination may be the source itself reached through an
              // alias (symlinked parent, link to the entry, other spelling on
              // a case-insensitive volume). Renaming onto itself must be a
              // reported no-op, never a replace.
              if (await sameLocalFile(entry.id, destPath)) throw new Error(SAME_FILE_ERROR)
              try {
                await fs.rename(entry.id, destPath)
              } catch (err: unknown) {
                // Cross-device move: copy then delete
                if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
                  const lst = await fs.lstat(entry.id)
                  if (lst.isSymbolicLink()) {
                    // Move the LINK, not what it points at.
                    await fs.symlink(await fs.readlink(entry.id), destPath)
                    await fs.unlink(entry.id)
                  } else if (entry.isContainer) {
                    await this.copyDir(entry.id, destPath)
                  } else {
                    await fs.copyFile(entry.id, destPath)
                  }
                  if (!lst.isSymbolicLink()) await fs.rm(entry.id, { recursive: true })
                } else {
                  throw err
                }
              }
            } catch (err) {
              errors.push({ entryId: entry.id, message: String(err) })
            }
          }
          return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
        }

        default:
          return { success: false, errors: [{ entryId: '', message: 'Unknown operation' }] }
      }
    } catch (err) {
      return { success: false, errors: [{ entryId: '', message: String(err) }] }
    }
  }

  /** `from` → `to` only changes letter case / Unicode form of ONE directory entry. */
  private async isCaseOnlyRename(from: string, to: string): Promise<boolean> {
    const fold = (p: string): string => path.basename(p).normalize('NFC').toLowerCase()
    if (fold(from) !== fold(to)) return false
    try {
      const [a, b] = await Promise.all([
        fs.lstat(from, { bigint: true }),
        fs.lstat(to, { bigint: true })
      ])
      return a.dev === b.dev && a.ino === b.ino
    } catch {
      return false
    }
  }

  /** Same-plugin transfer guard used by PluginManager.streamCopyFile. */
  async isSameFile(sourceEntryId: string, destLocationId: string, destFileName: string): Promise<boolean> {
    return sameLocalFile(sourceEntryId, path.join(destLocationId, destFileName))
  }

  private async direntToEntry(parentPath: string, dirent: import('fs').Dirent): Promise<Entry> {
    const fullPath = path.join(parentPath, dirent.name)
    const stat = await fs.stat(fullPath)
    const hidden = dirent.name.startsWith('.')
    const symlink = dirent.isSymbolicLink()

    if (dirent.isDirectory()) {
      return makeDirectoryEntry(fullPath, dirent.name, { meta: { extension: '' }, hidden, symlink })
    }
    const ext = getExtension(dirent.name)
    return makeFileEntry(fullPath, dirent.name, stat.size, stat.mtimeMs, {
      ext,
      iconHint: iconHintForExtension(ext),
      hidden,
      symlink,
      executable: stat.isFile() && isExecutableFile(process.platform, dirent.name, stat.mode)
    })
  }

  private async listRoots(): Promise<ReadDirectoryResult> {
    if (process.platform === 'win32') {
      return this.listWindowsDrives()
    }
    if (process.platform === 'darwin') {
      return this.listMacRoots()
    }
    return this.listLinuxRoots()
  }

  private async listLinuxRoots(): Promise<ReadDirectoryResult> {
    const entries: Entry[] = []

    entries.push(makeDirectoryEntry('/', '/ (root)', { iconHint: 'drive' }))
    entries.push(makeDirectoryEntry(os.homedir(), `~ (${os.userInfo().username})`))

    const pushMountPoints = async (baseDir: string, labelFn: (name: string) => { id: string; name: string }): Promise<void> => {
      try {
        const dirents = await fs.readdir(baseDir, { withFileTypes: true })
        for (const d of dirents) {
          if (!d.isDirectory()) continue
          const { id, name } = labelFn(d.name)
          entries.push(makeDirectoryEntry(id, name, { iconHint: 'drive' }))
        }
      } catch { /* directory may not exist */ }
    }

    await pushMountPoints('/mnt', (n) => ({ id: `/mnt/${n}`, name: `/mnt/${n}` }))
    const user = os.userInfo().username
    await pushMountPoints(`/media/${user}`, (n) => ({ id: `/media/${user}/${n}`, name: n }))
    await pushMountPoints(`/run/media/${user}`, (n) => ({ id: `/run/media/${user}/${n}`, name: n }))

    return { entries, location: 'Filesystems', parentId: null }
  }

  private async listMacRoots(): Promise<ReadDirectoryResult> {
    const entries: Entry[] = []

    entries.push(makeDirectoryEntry('/', '/ (Macintosh HD)', { iconHint: 'drive' }))
    entries.push(makeDirectoryEntry(os.homedir(), `~ (${os.userInfo().username})`))

    try {
      const volumes = await fs.readdir('/Volumes', { withFileTypes: true })
      for (const v of volumes) {
        if (v.isDirectory() && v.name !== 'Macintosh HD') {
          entries.push(makeDirectoryEntry(`/Volumes/${v.name}`, v.name, { iconHint: 'drive' }))
        }
      }
    } catch { /* /Volumes may not exist */ }

    return { entries, location: 'Filesystems', parentId: null }
  }

  private async listWindowsDrives(): Promise<ReadDirectoryResult> {
    const entries: Entry[] = []

    const driveInfo = await this.getWindowsDriveInfo()
    for (const drive of driveInfo) {
      const label = drive.label ? ` [${drive.label}]` : ''
      entries.push(makeDirectoryEntry(`${drive.letter}:\\`, `${drive.letter}:${label}`, {
        iconHint: 'drive',
        meta: { driveLabel: drive.label }
      }))
    }

    const wslDistros = await this.listWslDistros()
    for (const distro of wslDistros) {
      entries.push(makeDirectoryEntry(`//wsl.localhost/${distro}/`, `WSL: ${distro}`, {
        iconHint: 'network',
        meta: { wsl: true, distro }
      }))
    }

    return { entries, location: 'My Computer', parentId: null }
  }

  private getWindowsDriveInfo(): Promise<Array<{ letter: string; label: string }>> {
    return new Promise((resolve) => {
      exec(
        'powershell -Command "Get-PSDrive -PSProvider FileSystem | Select-Object Name,Description | ConvertTo-Json"',
        { timeout: 5000 },
        (err, stdout) => {
          if (err) {
            resolve(this.scanDriveLettersFallback())
            return
          }
          try {
            let data = JSON.parse(stdout.trim())
            if (!Array.isArray(data)) data = [data]
            const drives = data
              .filter((d: { Name: string }) => d.Name && d.Name.length === 1)
              .map((d: { Name: string; Description: string }) => ({
                letter: d.Name,
                label: d.Description || ''
              }))
              .sort((a: { letter: string }, b: { letter: string }) => a.letter.localeCompare(b.letter))
            resolve(drives)
          } catch {
            resolve(this.scanDriveLettersFallback())
          }
        }
      )
    })
  }

  private async scanDriveLettersFallback(): Promise<Array<{ letter: string; label: string }>> {
    const drives: Array<{ letter: string; label: string }> = []
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    for (const letter of letters) {
      try {
        await fs.access(`${letter}:\\`)
        drives.push({ letter, label: '' })
      } catch { /* skip */ }
    }
    return drives
  }

  private listWslDistros(): Promise<string[]> {
    return new Promise((resolve) => {
      exec('wsl --list --quiet', { timeout: 3000 }, (err, stdout) => {
        if (err) {
          resolve([])
          return
        }
        // wsl --list outputs UTF-16 with extra null bytes, clean it up
        const cleaned = stdout.replace(/\0/g, '').trim()
        const distros = cleaned
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
        resolve(distros)
      })
    })
  }

  private async copyDir(src: string, dest: string): Promise<void> {
    await fs.mkdir(dest, { recursive: true })
    const dirents = await fs.readdir(src, { withFileTypes: true })
    for (const dirent of dirents) {
      const srcPath = path.join(src, dirent.name)
      const destPath = path.join(dest, dirent.name)
      if (dirent.isDirectory()) {
        await this.copyDir(srcPath, destPath)
      } else {
        await fs.copyFile(srcPath, destPath)
      }
    }
  }

  async readAt(entryId: string, offset: number, length: number): Promise<Buffer> {
    const fd = await fs.open(entryId, 'r')
    try {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await fd.read(buf, 0, length, offset)
      return bytesRead < length ? buf.subarray(0, bytesRead) : buf
    } finally {
      await fd.close()
    }
  }

  async getSize(entryId: string): Promise<number> {
    const stat = await fs.stat(entryId)
    return stat.size
  }

  async createReadStream(entryId: string): Promise<NodeJS.ReadableStream | null> {
    try {
      await fs.access(entryId)
      return fsSync.createReadStream(entryId, { highWaterMark: 256 * 1024 })
    } catch {
      return null
    }
  }

  async statEntry(
    entryId: string
  ): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean; fileId?: string } | null> {
    try {
      const st = await fs.stat(entryId)
      const fileId = await localFileId(entryId)
      return {
        size: st.size,
        modifiedAt: st.mtimeMs,
        isDirectory: st.isDirectory(),
        ...(fileId ? { fileId } : {})
      }
    } catch {
      return null
    }
  }

  async exists(entryId: string): Promise<boolean> {
    try {
      await fs.access(entryId)
      return true
    } catch {
      return false
    }
  }

  async getDiskSpace(locationId: string): Promise<{ free: number; total: number } | null> {
    try {
      if (process.platform === 'win32') {
        // PowerShell gives the most accurate numbers for mapped drives
        const driveLetter = locationId.charAt(0).toUpperCase()
        return new Promise((resolve) => {
          exec(
            `powershell -Command "(Get-PSDrive ${driveLetter}).Free,(Get-PSDrive ${driveLetter}).Used"`,
            { timeout: 5000 },
            (err, stdout) => {
              if (err) return resolve({ free: 0, total: 0 })
              const lines = stdout.trim().split(/\r?\n/).map((s) => parseInt(s.trim(), 10))
              const free = lines[0] || 0
              const used = lines[1] || 0
              resolve({ free, total: free + used })
            }
          )
        })
      }
      const stats = await fs.statfs(locationId)
      return {
        free: Number(stats.bavail) * Number(stats.bsize),
        total: Number(stats.blocks) * Number(stats.bsize)
      }
    } catch {
      return null
    }
  }

  /**
   * Write a stream to `destLocationId/fileName`.
   *
   * A new file is written in place. An existing regular file is replaced
   * atomically: the data goes to a `.sc-part-*` sibling that is renamed over
   * the original only after a complete write, so a failed or cancelled copy
   * leaves the existing file intact. Around that:
   *  - a symlink destination is written through to its target (the link stays);
   *  - the replaced file's permission bits are kept;
   *  - a read-only destination is refused (EACCES), as an in-place write was;
   *  - the temp file is removed on every failure path, and only after the
   *    write stream has closed (Windows cannot unlink or rename an open file).
   */
  async writeFromStream(
    destLocationId: string,
    fileName: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    type Result = { success: boolean; bytesWritten: number; error?: string }
    const requestedPath = path.join(destLocationId, fileName)
    let bytesWritten = 0
    try {
      await fs.mkdir(path.dirname(requestedPath), { recursive: true })
      const { target, existing } = await resolveOverwriteTarget(requestedPath)

      // Swap-in only makes sense for a regular file; a device / FIFO is
      // written in place.
      const replacing = !!existing && existing.isFile()
      let writePath = replacing ? tempSiblingPath(target) : target
      let swapIn = replacing
      let handle: fs.FileHandle
      try {
        // 'wx': never write into something that appeared in the meantime.
        handle = await fs.open(writePath, existing && !replacing ? 'w' : 'wx')
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (!replacing || (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS')) throw err
        // The directory does not allow creating a sibling, but the file
        // itself is writable: fall back to the plain in-place overwrite.
        writePath = target
        swapIn = false
        handle = await fs.open(writePath, 'w')
      }
      /** Only a file this call created may ever be unlinked. */
      const ownsFile = swapIn || !existing

      return await new Promise<Result>((resolve) => {
        let failure: unknown = null
        const writeStream = handle.createWriteStream({ highWaterMark: 256 * 1024 })
        const fail = (err: unknown): void => {
          if (failure) return
          failure = err ?? new Error('Write failed')
          try {
            ;(stream as { unpipe?: (d?: unknown) => void }).unpipe?.(writeStream)
          } catch { /* ignore */ }
          writeStream.destroy()
        }
        const discard = async (): Promise<void> => {
          if (ownsFile) await fs.unlink(writePath).catch(() => {})
        }

        // 'close' fires once the descriptor is released — on success, on a
        // write error and after destroy() — so every exit goes through here.
        writeStream.on('close', () => {
          void (async () => {
            if (!failure && !writeStream.writableFinished) {
              failure = new Error('Write interrupted before the source ended')
            }
            if (failure) {
              await discard()
              resolve({ success: false, bytesWritten, error: String(failure) })
              return
            }
            if (!swapIn) {
              resolve({ success: true, bytesWritten })
              return
            }
            try {
              await fs.chmod(writePath, existing!.mode & 0o7777).catch(() => {})
              await fs.rename(writePath, target)
              resolve({ success: true, bytesWritten })
            } catch (err) {
              await discard()
              resolve({ success: false, bytesWritten, error: String(err) })
            }
          })()
        })
        writeStream.on('error', fail)
        stream.on('error', fail)
        stream.on('data', (chunk: Buffer) => {
          bytesWritten += chunk.length
        })

        // The source may have failed while this method was still preparing
        // the destination — its 'error' event is gone by now.
        const state = stream as { destroyed?: boolean; errored?: Error | null; readableEnded?: boolean }
        if (state.errored || (state.destroyed && !state.readableEnded)) {
          fail(state.errored ?? new Error('Source stream was closed before it could be read'))
          return
        }
        stream.pipe(writeStream)
      })
    } catch (err) {
      return { success: false, bytesWritten, error: String(err) }
    }
  }

  static getDefaultLocation(): string {
    return os.homedir()
  }
}
