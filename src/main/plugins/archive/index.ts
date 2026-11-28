import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import { createHash } from 'crypto'
import { pipeline } from 'stream/promises'
import { PassThrough } from 'stream'
import type {
  BrowsePlugin,
  PluginManifest,
  ReadDirectoryResult,
  PluginOperation,
  OperationRequest,
  OperationResult
} from '@shared/types'
import type { ArchiveDriver, ArchiveEntry } from './driver'
import type { SourceAccess } from './plugin-reader'
import { ZipDriver } from './drivers/zip'
import { TarDriver, TarReadOnlyDriver } from './drivers/tar'
import { SevenZDriver } from './drivers/sevenz'
import { resolveOverwriteTarget } from '../local-filesystem/safe-write'
import {
  parseLocation,
  getArchiveExtension,
  archiveBasename,
  archiveDirname,
  joinDestPath,
  buildDirectoryListing,
  isRemoteArchivePath,
  parseRemoteRef,
  extractedDestPath
} from './utils'

// ─── Module-level driver registry ─────────────────────────────────────────────
// Shared by ArchivePlugin instances and the extractFromZip backward-compat export.

const DRIVERS = new Map<string, ArchiveDriver>()

function registerDriver(driver: ArchiveDriver): void {
  for (const ext of driver.extensions) DRIVERS.set(ext, driver)
}

function getDriver(archivePath: string): ArchiveDriver | null {
  return DRIVERS.get(getArchiveExtension(archivePath)) ?? null
}

registerDriver(new ZipDriver())
registerDriver(new TarDriver())
registerDriver(new TarReadOnlyDriver())
registerDriver(new SevenZDriver())

// ─── Public format query ───────────────────────────────────────────────────────

export interface ArchiveFormatInfo {
  label: string
  extensions: string[]
  primaryExtension: string
  supportsWrite: boolean
}

/** Returns one entry per registered driver (deduplicated). */
export function getArchiveFormats(): ArchiveFormatInfo[] {
  const seen = new Set<ArchiveDriver>()
  const formats: ArchiveFormatInfo[] = []
  for (const driver of DRIVERS.values()) {
    if (!seen.has(driver)) {
      seen.add(driver)
      formats.push({
        label: driver.extensions[0].replace(/^\./, '').toUpperCase(),
        extensions: [...driver.extensions],
        primaryExtension: driver.extensions[0],
        supportsWrite: driver.supportsWrite
      })
    }
  }
  return formats
}

// ─── Backward-compat export (used by plugin-ipc.ts) ───────────────────────────

/**
 * Extract an entry from any supported archive format to a local directory.
 * Kept as a module-level export for backward compatibility with plugin-ipc.ts.
 */
export async function extractFromZip(
  archivePath: string,
  internalPath: string,
  destDir: string,
  onProgress?: (p: {
    currentFile: string
    filesDone: number
    bytesDone: number
    currentFileBytes?: number
    currentFileSize?: number
  }) => void
): Promise<{ success: boolean; error?: string; extractedCount: number }> {
  const driver = getDriver(archivePath)
  if (!driver) return { success: false, error: 'Unsupported archive format', extractedCount: 0 }
  const source = localSourceAccess(archivePath)
  const result = await driver.extract(source, internalPath, destDir, onProgress)
  return { success: result.success, error: result.error, extractedCount: result.count }
}

// ─── Source Access helpers ─────────────────────────────────────────────────────

/** Create a SourceAccess for a local file path. */
function localSourceAccess(filePath: string): SourceAccess {
  let cachedSize: number | null = null
  return {
    localPath: filePath,
    async readAt(offset: number, length: number): Promise<Buffer> {
      const fd = await fs.open(filePath, 'r')
      try {
        const buf = Buffer.alloc(length)
        const { bytesRead } = await fd.read(buf, 0, length, offset)
        return bytesRead < length ? buf.subarray(0, bytesRead) : buf
      } finally {
        await fd.close()
      }
    },
    createReadStream(): NodeJS.ReadableStream {
      return fsSync.createReadStream(filePath, { highWaterMark: 256 * 1024 })
    },
    get totalSize(): number {
      if (cachedSize === null) {
        cachedSize = fsSync.statSync(filePath).size
      }
      return cachedSize
    }
  }
}

const NESTED_READ_ONLY = 'Archives inside other archives are read-only'

function isNestedArchivePath(archivePath: string): boolean {
  return archivePath.startsWith('archive:')
}

/** Why a non-local archive cannot be modified (remote vs. nested). */
function readOnlyReason(archivePath: string): string {
  return isNestedArchivePath(archivePath) ? NESTED_READ_ONLY : 'Cannot modify remote archives'
}

/** Minimum surface the archive plugin needs from the plugin manager. */
export interface ArchivePluginHost {
  readAt(pluginId: string, entryId: string, offset: number, length: number): Promise<Buffer>
  getSize(pluginId: string, entryId: string): Promise<number>
  get(pluginId: string): BrowsePlugin | undefined
}

// ─── ArchivePlugin ─────────────────────────────────────────────────────────────

export { ArchivePlugin }

class ArchivePlugin implements BrowsePlugin {
  readonly manifest: PluginManifest = {
    id: 'archive',
    displayName: 'Archive Browser',
    version: '1.0.0',
    iconHint: 'archive',
    schemes: ['archive']
  }

  private host: ArchivePluginHost | null = null

  constructor(host?: ArchivePluginHost) {
    if (host) this.host = host
  }

  /**
   * Archives stored inside other archives are spooled to a session temp file
   * so drivers get cheap random access (a zip member can only be inflated
   * front to back). Keyed by member id + size + mtime; removed on dispose.
   */
  private nestedSpool = new Map<string, { key: string; file: Promise<string> }>()
  private spoolDir: Promise<string> | null = null

  async initialize(): Promise<boolean> { return true }

  async dispose(): Promise<void> {
    const dir = this.spoolDir
    this.spoolDir = null
    this.nestedSpool.clear()
    if (dir) {
      await dir.then((d) => fs.rm(d, { recursive: true, force: true })).catch(() => {})
    }
  }

  /** Attach the plugin-manager host. Must be called before remote archives can be browsed. */
  setHost(host: ArchivePluginHost): void {
    this.host = host
  }

  private requireHost(): ArchivePluginHost {
    if (!this.host) throw new Error('Archive plugin host not attached')
    return this.host
  }

  /** Create a SourceAccess for a remote archive via another plugin. */
  private remoteSourceAccess(pluginId: string, entryId: string, size: number): SourceAccess {
    const host = this.requireHost()
    return {
      readAt: (offset: number, length: number): Promise<Buffer> =>
        host.readAt(pluginId, entryId, offset, length),
      createReadStream: (): NodeJS.ReadableStream => {
        const plugin = host.get(pluginId)
        if (!plugin?.createReadStream) throw new Error(`Plugin ${pluginId} does not support streaming`)
        // createReadStream is async but callers need a synchronous stream; bridge with PassThrough.
        const pt = new PassThrough()
        plugin.createReadStream(entryId).then((stream) => {
          if (stream) stream.pipe(pt)
          else pt.destroy(new Error('Failed to create read stream'))
        }).catch((err: Error) => pt.destroy(err))
        return pt
      },
      totalSize: size
    }
  }

  /** Resolve an archive path to a SourceAccess. Handles both local and remote paths. */
  private async resolveSource(archivePath: string): Promise<SourceAccess> {
    if (isRemoteArchivePath(archivePath)) {
      const { pluginId, entryId } = parseRemoteRef(archivePath)
      if (pluginId === this.manifest.id) {
        return localSourceAccess(await this.spoolNestedArchive(entryId))
      }
      const host = this.requireHost()
      const size = await host.getSize(pluginId, entryId)
      return this.remoteSourceAccess(pluginId, entryId, size)
    }
    return localSourceAccess(archivePath)
  }

  /**
   * Materialize an archive that is itself a member of another archive
   * (`entryId` is an archive-plugin entry id) as a local temp file.
   */
  private async spoolNestedArchive(entryId: string): Promise<string> {
    const st = await this.statEntry(entryId)
    if (!st || st.isDirectory) throw new Error(`Archive not found: ${entryId}`)
    const key = `${st.size}|${st.modifiedAt}`
    const cached = this.nestedSpool.get(entryId)
    if (cached && cached.key === key) return cached.file

    const file = (async (): Promise<string> => {
      if (!this.spoolDir) this.spoolDir = fs.mkdtemp(path.join(os.tmpdir(), 'sc-nested-'))
      const dir = await this.spoolDir
      const hash = createHash('sha1').update(`${entryId}|${key}`).digest('hex').slice(0, 16)
      const target = path.join(dir, `${hash}${getArchiveExtension(entryId) || '.bin'}`)
      const stream = await this.createReadStream(entryId)
      if (!stream) throw new Error(`Cannot read nested archive: ${entryId}`)
      try {
        await pipeline(stream, fsSync.createWriteStream(target))
      } catch (err) {
        await fs.unlink(target).catch(() => {})
        throw err
      }
      return target
    })()

    this.nestedSpool.set(entryId, { key, file })
    if (cached) void cached.file.then((old) => fs.unlink(old)).catch(() => {})
    try {
      return await file
    } catch (err) {
      if (this.nestedSpool.get(entryId)?.file === file) this.nestedSpool.delete(entryId)
      throw err
    }
  }

  /** Check whether a file can be browsed as an archive. */
  static isArchive(filePath: string): boolean {
    return DRIVERS.has(getArchiveExtension(filePath))
  }

  // ── BrowsePlugin interface ──────────────────────────────────────────────────

  /**
   * locationId format: "archivePath::internalPath"
   * archivePath can be a local path or "pluginId:entryId" for remote archives
   */
  async readDirectory(locationId: string | null): Promise<ReadDirectoryResult> {
    if (!locationId) return { entries: [], location: 'Archives', parentId: null }
    const [archivePath, rawInternal] = parseLocation(locationId)
    // Directory prefixes always end with '/', whatever the caller passed.
    const trimmed = rawInternal.replace(/\\/g, '/').replace(/^\/+/, '')
    const internalPath = trimmed && !trimmed.endsWith('/') ? trimmed + '/' : trimmed
    const driver = getDriver(archivePath)
    if (!driver) return { entries: [], location: archivePath, parentId: null }
    const source = await this.resolveSource(archivePath)
    const allEntries = await driver.readEntries(source)
    return buildDirectoryListing(archivePath, internalPath, allEntries)
  }

  async resolveLocation(input: string): Promise<string | null> {
    if (!getDriver(input)) return null
    if (isRemoteArchivePath(input)) return `${input}::`
    try {
      await fs.access(input)
      return `${input}::`
    } catch {
      return null
    }
  }

  getSupportedOperations(): PluginOperation[] {
    return ['copy', 'delete', 'rename', 'move', 'createDirectory']
  }

  async executeOperation(op: OperationRequest): Promise<OperationResult> {
    const errors: Array<{ entryId: string; message: string }> = []

    // ── copy (extract to local or other archive) ────────────────────────────
    if (op.op === 'copy') {
      for (const entry of op.sourceEntries) {
        const [archivePath, internalPath] = parseLocation(entry.id)
        const driver = getDriver(archivePath)
        if (!driver) {
          errors.push({ entryId: entry.id, message: 'Unsupported archive format' })
          continue
        }
        try {
          const source = await this.resolveSource(archivePath)
          const result = await driver.extract(source, internalPath, op.destinationLocationId)
          if (!result.success) {
            errors.push({ entryId: entry.id, message: result.error || 'Extraction failed' })
          }
        } catch (err) {
          errors.push({ entryId: entry.id, message: String(err) })
        }
      }
      return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
    }

    // ── delete ──────────────────────────────────────────────────────────────
    if (op.op === 'delete') {
      const byArchive = new Map<string, string[]>()
      for (const entry of op.entries) {
        const [archivePath, internalPath] = parseLocation(entry.id)
        if (!byArchive.has(archivePath)) byArchive.set(archivePath, [])
        byArchive.get(archivePath)!.push(internalPath)
      }
      for (const [archivePath, requestedPaths] of byArchive) {
        const driver = getDriver(archivePath)
        let internalPaths = requestedPaths
        if (op.onlyIfEmpty) {
          // Post-move cleanup: never recursive. A folder that still holds a
          // file stays, and with it everything the user did not move.
          try {
            const remaining = await driver?.readEntries(await this.resolveSource(archivePath))
            internalPaths = requestedPaths.filter((p) => {
              const prefix = p.endsWith('/') ? p : p + '/'
              return !remaining?.some((e) => !e.isDirectory && e.path.startsWith(prefix))
            })
          } catch (err) {
            errors.push({ entryId: archivePath, message: String(err) })
            continue
          }
          if (internalPaths.length === 0) continue
        }
        if (!driver?.deleteEntries) {
          errors.push({ entryId: archivePath, message: 'This archive format does not support deletion' })
          continue
        }
        if (isRemoteArchivePath(archivePath)) {
          errors.push({ entryId: archivePath, message: readOnlyReason(archivePath) })
          continue
        }
        try {
          await driver.deleteEntries(archivePath, internalPaths)
        } catch (err) {
          errors.push({ entryId: archivePath, message: String(err) })
        }
      }
      return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
    }

    // ── rename ──────────────────────────────────────────────────────────────
    if (op.op === 'rename') {
      const [archivePath, internalPath] = parseLocation(op.entry.id)
      if (isRemoteArchivePath(archivePath)) {
        return { success: false, errors: [{ entryId: op.entry.id, message: readOnlyReason(archivePath) }] }
      }
      const driver = getDriver(archivePath)
      if (!driver?.renameEntry) {
        return { success: false, errors: [{ entryId: op.entry.id, message: 'This archive format does not support renaming' }] }
      }
      const isDir = internalPath.endsWith('/')
      const newInternalPath = archiveDirname(internalPath) + op.newName + (isDir ? '/' : '')
      try {
        await driver.renameEntry(archivePath, internalPath, newInternalPath)
      } catch (err) {
        errors.push({ entryId: op.entry.id, message: String(err) })
      }
      return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
    }

    // ── createDirectory (F7 inside an archive) ──────────────────────────────
    if (op.op === 'createDirectory') {
      const fail = (message: string): OperationResult => ({
        success: false,
        errors: [{ entryId: op.parentLocationId, message }]
      })
      const [archivePath, parentInternal] = parseLocation(op.parentLocationId)
      const name = (op.name || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      if (!name || name.split('/').some((part) => part === '' || part === '.' || part === '..')) {
        return fail('Enter a valid folder name')
      }
      if (isRemoteArchivePath(archivePath)) return fail(readOnlyReason(archivePath))
      const driver = getDriver(archivePath)
      if (!driver) return fail('Unsupported archive format')
      if (!driver.addDirectory) return fail('This archive format does not support creating folders')
      const parent = parentInternal.replace(/\\/g, '/').replace(/^\/+/, '')
      const dirPath = (parent && !parent.endsWith('/') ? parent + '/' : parent) + name + '/'
      try {
        const existing = await driver.readEntries(await this.resolveSource(archivePath))
        const asFile = dirPath.slice(0, -1)
        if (existing.some((e) => e.path === asFile && !e.isDirectory)) {
          return fail(`A file named "${name}" already exists here`)
        }
        if (existing.some((e) => e.path === dirPath || e.path.startsWith(dirPath))) {
          return fail(`A folder named "${name}" already exists here`)
        }
        await driver.addDirectory(archivePath, dirPath)
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err))
      }
      return { success: true }
    }

    // ── move (within same archive) ──────────────────────────────────────────
    if (op.op === 'move') {
      if (op.destinationPluginId !== 'archive') {
        return { success: false, errors: [{ entryId: '', message: 'Cross-plugin move should use copy+delete' }] }
      }
      const [destArchivePath, destInternalDir] = parseLocation(op.destinationLocationId)
      if (isRemoteArchivePath(destArchivePath)) {
        return { success: false, errors: [{ entryId: '', message: readOnlyReason(destArchivePath) }] }
      }
      const driver = getDriver(destArchivePath)
      if (!driver?.moveEntries) {
        return { success: false, errors: [{ entryId: '', message: 'This archive format does not support moving' }] }
      }
      const srcPaths = op.sourceEntries.map((e) => parseLocation(e.id)[1])
      try {
        await driver.moveEntries(destArchivePath, srcPaths, destInternalDir)
      } catch (err) {
        errors.push({ entryId: '', message: String(err) })
      }
      return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
    }

    return {
      success: false,
      errors: [{ entryId: '', message: `Operation "${(op as { op: string }).op}" not supported on archives` }]
    }
  }

  async writeFromStream(
    destLocationId: string,
    destFileName: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    const [archivePath, internalDir] = parseLocation(destLocationId)
    if (isRemoteArchivePath(archivePath)) {
      return {
        success: false,
        bytesWritten: 0,
        error: isNestedArchivePath(archivePath)
          ? NESTED_READ_ONLY
          : 'Cannot write to remote archives'
      }
    }
    const driver = getDriver(archivePath)
    if (!driver?.addFromStream) {
      return { success: false, bytesWritten: 0, error: 'This archive format does not support writing' }
    }
    const entryPath = internalDir
      ? (internalDir.endsWith('/') ? internalDir : internalDir + '/') + destFileName
      : destFileName
    return driver.addFromStream(archivePath, entryPath, stream)
  }

  async enumerateFiles(
    entryIds: string[],
    destDir: string
  ): Promise<Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }>> {
    const result: Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }> = []

    // Group by archive so we open each file only once
    const byArchive = new Map<string, string[]>()
    for (const id of entryIds) {
      const [archivePath, internalPath] = parseLocation(id)
      if (!byArchive.has(archivePath)) byArchive.set(archivePath, [])
      byArchive.get(archivePath)!.push(internalPath)
    }

    for (const [archivePath, internalPaths] of byArchive) {
      const driver = getDriver(archivePath)
      if (!driver) continue

      let allEntries: ArchiveEntry[]
      try {
        const source = await this.resolveSource(archivePath)
        allEntries = await driver.readEntries(source)
      } catch (err) {
        // Surface it: skipping an unreadable archive made the copy "succeed"
        // with nothing transferred.
        throw new Error(`Cannot read archive "${archivePath}": ${err instanceof Error ? err.message : String(err)}`)
      }

      // Directories are mostly implicit in archives (no entry of their own),
      // but a destination like sftp / smb needs every one created before a
      // file can be written into it — so each file's ancestors are listed
      // first, exactly once.
      const seenDirs = new Set<string>()
      const pushDir = (parentInternal: string, rel: string): void => {
        if (!rel || seenDirs.has(parentInternal + rel)) return
        const slash = rel.lastIndexOf('/')
        if (slash >= 0) pushDir(parentInternal, rel.slice(0, slash))
        seenDirs.add(parentInternal + rel)
        result.push({
          sourcePath: `${archivePath}::${parentInternal}${rel}/`,
          destPath: destDir ? joinDestPath(destDir, rel) : rel,
          size: 0,
          isDirectory: true,
          relativePath: rel
        })
      }
      /** `rel` is relative to the destination; `parentInternal + rel` is the path in the archive. */
      const push = (parentInternal: string, rel: string, ae: ArchiveEntry): void => {
        if (ae.isDirectory) {
          pushDir(parentInternal, rel)
          return
        }
        const slash = rel.lastIndexOf('/')
        if (slash >= 0) pushDir(parentInternal, rel.slice(0, slash))
        result.push({
          sourcePath: `${archivePath}::${ae.path}`,
          destPath: destDir ? joinDestPath(destDir, rel) : rel,
          size: ae.size,
          isDirectory: false,
          relativePath: rel
        })
      }

      for (const internalPath of internalPaths) {
        if (!internalPath) {
          // Entire archive
          for (const ae of allEntries) {
            const rel = ae.path.replace(/\/$/, '')
            if (rel) push('', rel, ae)
          }
        } else if (internalPath.endsWith('/')) {
          // Directory subtree
          if (!allEntries.some((e) => e.path.startsWith(internalPath))) {
            throw new Error(`Not found in archive: ${internalPath}`)
          }
          const parentInternal = archiveDirname(internalPath)
          pushDir(parentInternal, archiveBasename(internalPath))
          for (const ae of allEntries) {
            if (!ae.path.startsWith(internalPath) || ae.path === internalPath) continue
            push(parentInternal, ae.path.slice(parentInternal.length).replace(/\/$/, ''), ae)
          }
        } else {
          // Single file
          const ae = allEntries.find((e) => e.path === internalPath)
          if (!ae) throw new Error(`Not found in archive: ${internalPath}`)
          result.push({
            sourcePath: `${archivePath}::${internalPath}`,
            destPath: destDir ? joinDestPath(destDir, archiveBasename(internalPath)) : archiveBasename(internalPath),
            size: ae.size,
            isDirectory: false,
            relativePath: archiveBasename(internalPath)
          })
        }
      }
    }

    return result
  }

  /**
   * Extract one archive member straight to a local dest file, reporting
   * mid-file bytes via onProgress. Used by streamCopyFile for archive→disk
   * so we do not extract-to-temp then copy (that froze the current-file bar).
   */
  async extractToLocal(
    entryId: string,
    destDir: string,
    destFileName: string,
    onProgress?: (bytesCopied: number, totalBytes?: number) => void,
    signal?: AbortSignal
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    const [archivePath, internalPath] = parseLocation(entryId)
    if (!internalPath || internalPath.endsWith('/')) {
      return { success: false, bytesWritten: 0, error: 'Cannot extract a directory as a single file' }
    }
    const driver = getDriver(archivePath)
    if (!driver) return { success: false, bytesWritten: 0, error: 'Unsupported archive format' }

    // The member is unpacked into a private temp directory INSIDE destDir
    // (same volume, so the final step is a rename) and only moved onto the
    // requested name after a complete, un-cancelled extract. Drivers write
    // `<dir>/<original name>`; pointing them at destDir itself would overwrite
    // an unrelated existing file of that name. A pre-existing destination is
    // never unlinked here: on cancel / error it is simply left alone.
    const requestedPath = path.join(destDir, destFileName)
    let tmpDir: string | null = null
    try {
      if (signal?.aborted) {
        return { success: false, bytesWritten: 0, error: 'Cancelled' }
      }
      const source = await this.resolveSource(archivePath)
      await fs.mkdir(destDir, { recursive: true })
      // Same overwrite rules as a streamed write: through a symlink, never
      // onto a directory or a read-only file.
      const { target: finalPath } = await resolveOverwriteTarget(requestedPath)
      tmpDir = await fs.mkdtemp(path.join(destDir, '.sc-extract-'))

      const result = await driver.extract(
        source,
        internalPath,
        tmpDir,
        (p) => {
          if (signal?.aborted) return
          const bytes = p.currentFileBytes ?? 0
          onProgress?.(bytes, p.currentFileSize)
        },
        signal
      )
      if (signal?.aborted || result.error === 'Cancelled') {
        return { success: false, bytesWritten: 0, error: 'Cancelled' }
      }
      if (!result.success) {
        return { success: false, bytesWritten: 0, error: result.error || 'Extract failed' }
      }

      const nested = extractedDestPath(tmpDir, internalPath)
      const flat = path.join(tmpDir, archiveBasename(internalPath))
      let written = nested
      try {
        await fs.access(nested)
      } catch {
        written = flat
        await fs.access(flat)
      }
      const size = (await fs.stat(written)).size
      if (signal?.aborted) return { success: false, bytesWritten: 0, error: 'Cancelled' }
      await fs.rename(written, finalPath)

      onProgress?.(size, size)
      return { success: true, bytesWritten: size }
    } catch (err) {
      if (signal?.aborted || String(err).includes('Cancelled')) {
        return { success: false, bytesWritten: 0, error: 'Cancelled' }
      }
      return { success: false, bytesWritten: 0, error: String(err) }
    } finally {
      if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async createReadStream(entryId: string): Promise<NodeJS.ReadableStream | null> {
    const [archivePath, internalPath] = parseLocation(entryId)
    if (!internalPath || internalPath.endsWith('/')) return null
    const driver = getDriver(archivePath)
    if (!driver) return null
    const source = await this.resolveSource(archivePath)
    return driver.createReadStream(source, internalPath)
  }

  async readAt(entryId: string, offset: number, length: number): Promise<Buffer> {
    const [archivePath, internalPath] = parseLocation(entryId)
    if (!internalPath || internalPath.endsWith('/')) throw new Error('Cannot readAt on a directory')
    const driver = getDriver(archivePath)
    if (!driver) throw new Error('Unsupported archive format')

    // Read the file from the archive into a buffer, then slice
    const source = await this.resolveSource(archivePath)
    const stream = await driver.createReadStream(source, internalPath)
    if (!stream) throw new Error('Failed to open archive entry')

    // Read the full entry content and return the requested range
    const chunks: Buffer[] = []
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      chunks.push(chunk)
    }
    const fullContent = Buffer.concat(chunks)
    return fullContent.subarray(offset, offset + length)
  }

  async getSize(entryId: string): Promise<number> {
    const [archivePath, internalPath] = parseLocation(entryId)
    if (!internalPath) throw new Error('Cannot get size of archive root')
    const driver = getDriver(archivePath)
    if (!driver) throw new Error('Unsupported archive format')

    const source = await this.resolveSource(archivePath)
    const allEntries = await driver.readEntries(source)
    const entry = allEntries.find((e) => e.path === internalPath || e.path === internalPath.replace(/\/$/, ''))
    if (!entry) throw new Error(`Entry not found: ${internalPath}`)
    return entry.size
  }

  async statEntry(
    entryId: string
  ): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean } | null> {
    try {
      const [archivePath, internalPath] = parseLocation(entryId)
      if (!internalPath) return null
      const driver = getDriver(archivePath)
      if (!driver) return null
      const source = await this.resolveSource(archivePath)
      const allEntries = await driver.readEntries(source)
      const entry = allEntries.find(
        (e) => e.path === internalPath || e.path === internalPath.replace(/\/$/, '')
      )
      if (!entry) {
        // Directories usually have no entry of their own — they exist because
        // something lives under them (same rule readDirectory lists by).
        const dirPrefix = internalPath.endsWith('/') ? internalPath : internalPath + '/'
        if (allEntries.some((e) => e.path.startsWith(dirPrefix))) {
          return { size: 0, modifiedAt: 0, isDirectory: true }
        }
        return null
      }
      return {
        size: entry.size,
        modifiedAt: entry.modifiedAt?.getTime?.() ?? 0,
        isDirectory: entry.isDirectory
      }
    } catch {
      return null
    }
  }

  async exists(entryId: string): Promise<boolean> {
    const st = await this.statEntry(entryId)
    return !!st
  }
}
