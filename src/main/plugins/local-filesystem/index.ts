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
  invalidEntryName,
  renameTargetExistsError,
  localFileId,
  resolveOverwriteTarget,
  sameLocalFile,
  tempSiblingPath
} from './safe-write'

/**
 * An enumerated item plus why it could not be read. `scanError` is set on an
 * item the scan could not read (or a folder whose listing failed); the
 * executor reports it per item and carries on with the rest.
 */
export type ScannedItem = EnumeratedItem & { scanError?: string }

function scanErrorText(err: unknown): string {
  const e = err as NodeJS.ErrnoException
  if (e?.code === 'EACCES' || e?.code === 'EPERM') return 'Permission denied — the item could not be read'
  if (e?.code === 'ENOENT') return 'The item no longer exists'
  return `Could not read the item: ${e?.code || e?.message || String(err)}`
}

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
    // An entry that cannot even be lstat'ed (it vanished between readdir and
    // stat) is gone; every entry that still exists is listed.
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
    const result: ScannedItem[] = []
    // Symbolic links are NEVER walked into. A link is one item (`isSymlink`)
    // that the copy / move step recreates as a link. Following them copied
    // the link's target instead — for a link to ".." that was the whole
    // parent tree (the old cycle guard only knew the walk's own ancestors),
    // and a move would have emptied the target.
    // The one exception: a copy to a plugin that cannot hold links (sftp, s3,
    // an archive…) copies a link to a regular FILE as that file's content.
    const destCanHoldLinks =
      !options?.destinationPluginId || options.destinationPluginId === this.manifest.id
    const linkedFilesAsContent = options?.operation === 'copy' && !destCanHoldLinks

    const walk = async (srcPath: string, relBase: string): Promise<void> => {
      const name = path.basename(srcPath)
      // Always `/`-separated, whatever the host separator is.
      const relativePath = relBase ? `${relBase}/${name}` : name
      const destPath = joinDestIdOrEmpty(destDir, relativePath)

      let lst: import('fs').Stats
      try {
        lst = await fs.lstat(srcPath)
      } catch (err) {
        // One unreadable item must not abort the whole scan: it is reported
        // as a failure of its own and the rest is still transferred.
        result.push({ sourcePath: srcPath, destPath, size: 0, isDirectory: false, relativePath, scanError: scanErrorText(err) })
        return
      }

      if (lst.isSymbolicLink()) {
        if (linkedFilesAsContent) {
          const target = await fs.stat(srcPath).catch(() => null)
          if (target?.isFile()) {
            result.push({ sourcePath: srcPath, destPath, size: target.size, isDirectory: false, relativePath })
            return
          }
        }
        result.push({ sourcePath: srcPath, destPath, size: 0, isDirectory: false, relativePath, isSymlink: true })
        return
      }

      if (!lst.isDirectory()) {
        result.push({ sourcePath: srcPath, destPath, size: lst.size, isDirectory: false, relativePath })
        return
      }

      const dirItem: ScannedItem = { sourcePath: srcPath, destPath, size: 0, isDirectory: true, relativePath }
      result.push(dirItem)
      let children: string[]
      try {
        children = await fs.readdir(srcPath)
      } catch (err) {
        // The folder itself is still created at the destination (and kept at
        // the source of a move); its unreadable content is a failure.
        dirItem.scanError = scanErrorText(err)
        return
      }
      for (const child of children) {
        await walk(path.join(srcPath, child), relativePath)
      }
    }

    for (const srcPath of entryIds) {
      await walk(srcPath, '')
    }

    return result
  }

  async executeOperation(op: OperationRequest): Promise<OperationResult> {
    try {
      switch (op.op) {
        case 'createDirectory': {
          // `a/b/c` creates the chain (Total Commander does too), but a
          // segment of "." / ".." would silently "create" a folder that is
          // already there, somewhere else.
          const segments = op.name.split(/[\\/]+/).filter((s) => s !== '')
          if (segments.length === 0) throw new Error('The folder name is empty')
          if (segments.some((s) => s === '.' || s === '..')) {
            throw new Error(`"${op.name}" is not a valid folder name`)
          }
          await fs.mkdir(path.join(op.parentLocationId, op.name), { recursive: true })
          return { success: true }
        }

        case 'rename': {
          // A rename stays in its folder: a separator in the new name would
          // turn it into a silent move, "." / ".." are not names at all.
          const nameError = invalidEntryName(op.newName)
          if (nameError) throw new Error(nameError)
          const dir = path.dirname(op.entry.id)
          const target = path.join(dir, op.newName)
          if (target !== op.entry.id) {
            if (await sameLocalFile(op.entry.id, target)) {
              // Same file under another name. The only legitimate case is a
              // case-only rename of one directory entry on a case-insensitive
              // volume; anything else (a symlink to the entry, an alias) would
              // replace the data with a link to itself.
              if (!(await this.isCaseOnlyRename(op.entry.id, target))) {
                throw new Error(SAME_FILE_ERROR)
              }
            } else {
              // fs.rename replaces whatever is at the target without asking.
              // Only a caller that already got the user's "overwrite" answer
              // (`overwrite: true`, a file onto a file) may do that.
              const existing = await fs.lstat(target).catch(() => null)
              if (existing) {
                const source = await fs.lstat(op.entry.id)
                const mayReplace =
                  (op as { overwrite?: boolean }).overwrite === true &&
                  !existing.isDirectory() &&
                  !source.isDirectory()
                if (!mayReplace) throw new Error(renameTargetExistsError(op.newName))
              }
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
              const lst = await fs.lstat(entry.id)
              if (lst.isSymbolicLink()) {
                // A link is copied AS a link (same target text), never followed.
                if (await fs.lstat(destPath).catch(() => null)) throw new Error(renameTargetExistsError(entry.name))
                await fs.symlink(await fs.readlink(entry.id), destPath)
                continue
              }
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
          // Optional extensions (not yet in the shared request type):
          //  - destinationName: land a SINGLE entry under another name, in
          //    one step (no intermediate name that could clobber a bystander);
          //  - overwrite: the user already agreed to replace an existing file.
          const ext = op as { destinationName?: string; overwrite?: boolean }
          for (const entry of op.sourceEntries) {
            try {
              let destName = entry.name
              if (ext.destinationName !== undefined) {
                if (op.sourceEntries.length !== 1) {
                  throw new Error('A destination name needs exactly one source entry')
                }
                const nameError = invalidEntryName(ext.destinationName)
                if (nameError) throw new Error(nameError)
                destName = ext.destinationName
              }
              const destPath = path.join(op.destinationLocationId, destName)
              // The destination may be the source itself reached through an
              // alias (symlinked parent, link to the entry, other spelling on
              // a case-insensitive volume). Renaming onto itself must be a
              // reported no-op, never a replace.
              if (await sameLocalFile(entry.id, destPath)) throw new Error(SAME_FILE_ERROR)
              // fs.rename replaces an existing file (or empty folder) without
              // asking — only allowed for file-onto-file after an explicit yes.
              const existing = await fs.lstat(destPath).catch(() => null)
              if (existing) {
                const source = await fs.lstat(entry.id)
                const mayReplace =
                  ext.overwrite === true && !existing.isDirectory() && !source.isDirectory()
                if (!mayReplace) throw new Error(renameTargetExistsError(destName))
              }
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
    const hidden = dirent.name.startsWith('.')
    const symlink = dirent.isSymbolicLink()
    let stat: import('fs').Stats
    try {
      stat = await fs.stat(fullPath)
    } catch (err) {
      // A link whose target is missing, a link loop, or an entry we may not
      // stat (folder without search permission): it is still THERE and must
      // be listed — otherwise it can be neither seen nor deleted. A dangling
      // link is shown as a link file.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' && !symlink) throw err // vanished
      const lst = await fs.lstat(fullPath).catch(() => null)
      if (!symlink && dirent.isDirectory()) {
        return makeDirectoryEntry(fullPath, dirent.name, { meta: { extension: '' }, hidden })
      }
      const ext = getExtension(dirent.name)
      return makeFileEntry(fullPath, dirent.name, lst?.size ?? 0, lst?.mtimeMs ?? 0, {
        ext,
        iconHint: iconHintForExtension(ext),
        hidden,
        symlink,
        ...(symlink ? { meta: { brokenLink: true } } : {})
      })
    }

    // A link to a folder IS a folder for browsing (Enter follows it); the
    // `symlink` attribute keeps operations from treating it as a subtree.
    if (dirent.isDirectory() || (symlink && stat.isDirectory())) {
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
      if (dirent.isSymbolicLink()) {
        // Recreate the link; following it could copy a whole other tree.
        await fs.symlink(await fs.readlink(srcPath), destPath)
      } else if (dirent.isDirectory()) {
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
