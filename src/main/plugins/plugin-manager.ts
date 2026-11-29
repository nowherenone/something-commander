import { Transform, Readable, finished } from 'stream'
import type {
  BrowsePlugin,
  EnumerateOptions,
  EnumeratedItem,
  PluginManifest,
  ReadDirectoryResult
} from '@shared/types'
import type { OperationRequest, OperationResult, PluginOperation } from '@shared/types'
import { splitEntryParentAndName } from '@shared/entry-write-path'
import { joinDestId, joinDestIdOrEmpty, joinLocation, splitLocation, locationStyle } from '@shared/location-id'

export const SAME_FILE_ERROR = 'Source and destination are the same file'

/** How long a destination gets to clean up after the source stream failed. */
const SOURCE_ERROR_GRACE_MS = 5000

export class PluginManager {
  private plugins: Map<string, BrowsePlugin> = new Map()
  /** Active stream copies — cancelStreamCopy(transferId) destroys their pipes. */
  private activeStreamCopies = new Map<string, () => void>()
  /** Cancels that arrived before the transfer registered its abort handler. */
  private pendingCancels = new Set<string>()
  /**
   * Live byte counts for in-flight stream copies.
   * Renderer polls this via IPC — does not depend on webContents.send (which can
   * stall while main is busy inflating a large zip member).
   */
  private transferBytes = new Map<string, number>()

  register(plugin: BrowsePlugin): void {
    this.plugins.set(plugin.manifest.id, plugin)
  }

  /** Abort an in-flight streamCopyFile (renderer cancel). Safe if already finished. */
  cancelStreamCopy(transferId: string): void {
    const abort = this.activeStreamCopies.get(transferId)
    if (abort) {
      abort()
      return
    }
    // Not registered yet (still opening source / zip entry) — remember for later
    this.pendingCancels.add(transferId)
  }

  /** Bytes written so far for a transfer (0 if unknown / finished). */
  getStreamCopyProgress(transferId: string): number {
    return this.transferBytes.get(transferId) ?? 0
  }

  get(pluginId: string): BrowsePlugin | undefined {
    return this.plugins.get(pluginId)
  }

  unregister(pluginId: string): void {
    this.plugins.delete(pluginId)
  }

  resolveScheme(scheme: string): BrowsePlugin | undefined {
    for (const plugin of this.plugins.values()) {
      if (plugin.manifest.schemes.includes(scheme)) {
        return plugin
      }
    }
    return undefined
  }

  listPlugins(): PluginManifest[] {
    return Array.from(this.plugins.values()).map((p) => p.manifest)
  }

  async initializeAll(): Promise<void> {
    for (const plugin of this.plugins.values()) {
      const ok = await plugin.initialize()
      if (!ok) {
        console.error(`Plugin ${plugin.manifest.id} failed to initialize`)
      }
    }
  }

  async disposeAll(): Promise<void> {
    for (const plugin of this.plugins.values()) {
      await plugin.dispose()
    }
  }

  async readDirectory(pluginId: string, locationId: string | null): Promise<ReadDirectoryResult> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    return plugin.readDirectory(locationId)
  }

  async resolveLocation(pluginId: string, input: string): Promise<string | null> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    return plugin.resolveLocation(input)
  }

  getSupportedOperations(pluginId: string): PluginOperation[] {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    return plugin.getSupportedOperations()
  }

  async executeOperation(pluginId: string, op: OperationRequest): Promise<OperationResult> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    if (op.op === 'delete' && op.onlyIfEmpty && !this.honoursOnlyIfEmpty(plugin)) {
      return this.deleteOnlyIfEmpty(plugin, op)
    }
    return plugin.executeOperation(op)
  }

  /** Built-in plugins implement `onlyIfEmpty`; others must declare it. */
  private honoursOnlyIfEmpty(plugin: BrowsePlugin): boolean {
    return !!locationStyle(plugin.manifest.id) || plugin.manifest.supportsDeleteOnlyIfEmpty === true
  }

  /**
   * `delete` + `onlyIfEmpty` for a plugin that does not declare support: its
   * delete may well be recursive, so the manager verifies emptiness itself and
   * only forwards containers it has seen empty. A non-empty folder is skipped
   * (that is what onlyIfEmpty means); one that cannot be listed is reported.
   */
  private async deleteOnlyIfEmpty(
    plugin: BrowsePlugin,
    op: Extract<OperationRequest, { op: 'delete' }>
  ): Promise<OperationResult> {
    const errors: Array<{ entryId: string; message: string }> = []
    const removable: typeof op.entries = []
    for (const entry of op.entries) {
      if (!entry.isContainer) {
        removable.push(entry)
        continue
      }
      try {
        const listing = await plugin.readDirectory(entry.id)
        if (listing.entries.length === 0) removable.push(entry)
      } catch (err) {
        errors.push({
          entryId: entry.id,
          message: `Not removed: could not verify the folder is empty (${err instanceof Error ? err.message : String(err)})`
        })
      }
    }
    if (removable.length > 0) {
      const res = await plugin.executeOperation({ ...op, entries: removable })
      if (!res.success) errors.push(...(res.errors ?? [{ entryId: '', message: 'Delete failed' }]))
    }
    return { success: errors.length === 0, errors: errors.length > 0 ? errors : undefined }
  }

  async enumerateFiles(
    pluginId: string,
    entryIds: string[],
    destDir: string,
    options?: EnumerateOptions
  ): Promise<EnumeratedItem[]> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    if (plugin.enumerateFiles) {
      return plugin.enumerateFiles(entryIds, destDir, options)
    }
    // Generic fallback using readDirectory recursion (works for plugins that implement readDirectory)
    return this.genericEnumerate(pluginId, entryIds, destDir)
  }

  private async genericEnumerate(
    pluginId: string,
    entryIds: string[],
    destDir: string
  ): Promise<Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }>> {
    const result: Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }> = []

    // Listing errors propagate (a swallowed error = "copied" nothing, silently).
    const walk = async (locId: string, _destBase: string, relBase: string): Promise<void> => {
      const dir = await this.readDirectory(pluginId, locId)
      for (const entry of dir.entries) {
        const childRel = relBase ? `${relBase}/${entry.name}` : entry.name
        const childDest = joinDestIdOrEmpty(destDir, childRel)
        if (entry.isContainer) {
          result.push({ sourcePath: entry.id, destPath: childDest, size: 0, isDirectory: true, relativePath: childRel })
          await walk(entry.id, childDest, childRel)
        } else {
          result.push({ sourcePath: entry.id, destPath: childDest, size: Math.max(0, entry.size || 0), isDirectory: false, relativePath: childRel })
        }
      }
    }

    for (const id of entryIds) {
      const base = id.replace(/[/\\]+$/, '').split(/::|[/\\]/).pop() || 'item'
      const dBase = joinDestIdOrEmpty(destDir, base)
      // Ask the plugin what this is; only fall back to "try to list it" when
      // it cannot say. (Assuming "directory" turned every single-file copy
      // into an empty folder at the destination.)
      const st = await this.statEntry(pluginId, id)
      let isDir = st?.isDirectory
      if (isDir === undefined) {
        try {
          await this.readDirectory(pluginId, id)
          isDir = true
        } catch {
          isDir = false
        }
      }
      if (isDir) {
        result.push({ sourcePath: id, destPath: dBase, size: 0, isDirectory: true, relativePath: base })
        await walk(id, dBase, base)
      } else {
        result.push({ sourcePath: id, destPath: dBase, size: Math.max(0, st?.size ?? 0), isDirectory: false, relativePath: base })
      }
    }
    return result
  }

  async readAt(pluginId: string, entryId: string, offset: number, length: number): Promise<Buffer> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    if (!plugin.readAt) throw new Error(`Plugin ${pluginId} does not support readAt`)
    return plugin.readAt(entryId, offset, length)
  }

  async getSize(pluginId: string, entryId: string): Promise<number> {
    const plugin = this.get(pluginId)
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`)
    if (!plugin.getSize) throw new Error(`Plugin ${pluginId} does not support getSize`)
    return plugin.getSize(entryId)
  }

  async statEntry(
    pluginId: string,
    entryId: string
  ): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean; fileId?: string } | null> {
    const plugin = this.get(pluginId)
    if (!plugin) return null
    if (plugin.statEntry) return plugin.statEntry(entryId)
    if (plugin.getSize) {
      try {
        const size = await plugin.getSize(entryId)
        return { size, modifiedAt: 0 }
      } catch { return null }
    }
    return null
  }

  async exists(pluginId: string, entryId: string): Promise<boolean> {
    const plugin = this.get(pluginId)
    if (!plugin) return false
    if (plugin.exists) return plugin.exists(entryId)
    // fallback try stat
    const s = await this.statEntry(pluginId, entryId)
    return !!s
  }

  /**
   * Write full text/binary content to an entry via the plugin's writeFromStream.
   * Works for local-filesystem, sftp, smb, s3, archive (writable formats), etc.
   */
  async writeEntryContent(
    pluginId: string,
    entryId: string,
    content: string | Buffer
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    const plugin = this.get(pluginId)
    if (!plugin) {
      return { success: false, bytesWritten: 0, error: `Unknown plugin: ${pluginId}` }
    }
    if (!plugin.writeFromStream) {
      return {
        success: false,
        bytesWritten: 0,
        error: `Plugin "${plugin.manifest.displayName}" does not support writing`
      }
    }

    // Built-in plugins: split by that plugin's id grammar (an sftp id and an
    // archive id both contain `::` but mean different things).
    let destLocationId: string
    let fileName: string
    if (locationStyle(pluginId)) {
      const parts = splitLocation(pluginId, entryId)
      destLocationId = parts.parent
      fileName = parts.name
    } else {
      ;({ destLocationId, fileName } = splitEntryParentAndName(entryId))
    }
    if (!fileName) {
      return { success: false, bytesWritten: 0, error: 'Invalid entry path (missing file name)' }
    }
    if (!destLocationId && pluginId !== 'local-filesystem') {
      // local may use drive-root edge cases; remotes always need a parent location
      return { success: false, bytesWritten: 0, error: 'Invalid entry path (missing parent location)' }
    }

    try {
      const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content
      const stream = Readable.from(buf)
      return await plugin.writeFromStream(destLocationId, fileName, stream)
    } catch (err) {
      return { success: false, bytesWritten: 0, error: String(err) }
    }
  }

  /**
   * Unified content read for viewer/editor/quickview.
   * Uses readAt + getSize when available; falls back for local if needed.
   */
  async readEntryContent(
    pluginId: string,
    entryId: string,
    offset = 0,
    length?: number
  ): Promise<{ data: string | Buffer; totalSize: number; isBinary: boolean; error?: string }> {
    const plugin = this.get(pluginId)
    if (!plugin) return { data: '', totalSize: 0, isBinary: false, error: 'Unknown plugin' }

    try {
      let totalSize = 0
      if (plugin.getSize) {
        totalSize = await plugin.getSize(entryId)
      }

      const readLen = length ?? Math.min(512 * 1024, totalSize || 512 * 1024)
      let buf: Buffer
      if (plugin.readAt) {
        buf = await plugin.readAt(entryId, offset, readLen)
      } else if (plugin.createReadStream) {
        // fallback stream read for first chunk
        const stream = await plugin.createReadStream(entryId)
        if (!stream) throw new Error('No stream')
        const chunks: Buffer[] = []
        let got = 0
        await new Promise<void>((resolve, reject) => {
          stream.on('data', (c: Buffer) => {
            if (got < readLen) {
              const need = Math.min(readLen - got, c.length)
              chunks.push(c.slice(0, need))
              got += need
            }
          })
          stream.on('end', resolve)
          stream.on('error', reject)
        })
        buf = Buffer.concat(chunks)
      } else {
        throw new Error('No read method')
      }

      // detect binary
      let isBinary = false
      for (let i = 0; i < Math.min(buf.length, 8192); i++) {
        if (buf[i] === 0) { isBinary = true; break }
      }

      return {
        data: isBinary ? buf : buf.toString('utf-8'),
        totalSize: totalSize || buf.length,
        isBinary
      }
    } catch (err) {
      return { data: '', totalSize: 0, isBinary: false, error: String(err) }
    }
  }

  /**
   * Would a same-plugin transfer write onto its own source? Asks the plugin
   * when it can tell (local: realpath / inode, so aliases are caught) and
   * always compares the ids themselves.
   */
  private async isSelfCopy(
    plugin: BrowsePlugin,
    sourceEntryId: string,
    destLocationId: string,
    destFileName: string
  ): Promise<boolean> {
    try {
      const pluginId = plugin.manifest.id
      const destId = locationStyle(pluginId)
        ? joinLocation(pluginId, destLocationId, destFileName)
        : joinDestId(destLocationId, destFileName)
      if (destId === sourceEntryId) return true
    } catch {
      /* unrepresentable name — the write itself will report it */
    }
    if (plugin.isSameFile) {
      return plugin.isSameFile(sourceEntryId, destLocationId, destFileName)
    }
    return false
  }

  /**
   * Stream-copy a single file between any two plugins.
   * Returns bytes written. Sends progress via onProgress callback.
   * Pass transferId so the renderer can cancel via cancelStreamCopy (AbortSignal
   * cannot cross Electron IPC).
   */
  async streamCopyFile(
    sourcePluginId: string,
    sourceEntryId: string,
    destPluginId: string,
    destLocationId: string,
    destFileName: string,
    onProgress?: (bytesCopied: number) => void,
    transferId?: string
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    type CopyResult = { success: boolean; bytesWritten: number; error?: string }

    const sourcePlugin = this.get(sourcePluginId)
    const destPlugin = this.get(destPluginId)
    if (!sourcePlugin) return { success: false, bytesWritten: 0, error: `Unknown source plugin: ${sourcePluginId}` }
    if (!destPlugin) return { success: false, bytesWritten: 0, error: `Unknown dest plugin: ${destPluginId}` }
    if (!sourcePlugin.createReadStream) {
      return { success: false, bytesWritten: 0, error: `Source plugin ${sourcePluginId} does not support streaming` }
    }
    if (!destPlugin.writeFromStream) {
      return { success: false, bytesWritten: 0, error: `Dest plugin ${destPluginId} does not support streaming` }
    }

    if (transferId && this.pendingCancels.has(transferId)) {
      this.pendingCancels.delete(transferId)
      return { success: false, bytesWritten: 0, error: 'Cancelled' }
    }

    let cancelled = false
    let bytesCopied = 0
    let lastReportBytes = 0
    let lastReportTime = 0
    let readStream: NodeJS.ReadableStream | null = null
    let progressStream: Transform | null = null
    let settleCancel: ((r: CopyResult) => void) | null = null
    /** Set once the transfer has returned — later stream events are teardown noise. */
    let transferOver = false
    const abortController = new AbortController()
    const cancelRace = new Promise<CopyResult>((resolve) => {
      settleCancel = resolve
    })

    const REPORT_EVERY_BYTES = 256 * 1024
    const REPORT_EVERY_MS = 50

    const destroyStreams = (): void => {
      try {
        if (readStream && progressStream) {
          ;(readStream as NodeJS.ReadableStream & { unpipe?: (d?: unknown) => void }).unpipe?.(progressStream)
        }
      } catch { /* ignore */ }
      try {
        ;(readStream as { destroy?: (e?: Error) => void } | null)?.destroy?.(new Error('Cancelled'))
      } catch { /* ignore */ }
      try {
        progressStream?.destroy(new Error('Cancelled'))
      } catch { /* ignore */ }
    }

    const abort = (): void => {
      if (cancelled) return
      cancelled = true
      try {
        abortController.abort()
      } catch { /* ignore */ }
      destroyStreams()
      settleCancel?.({ success: false, bytesWritten: bytesCopied, error: 'Cancelled' })
    }

    // Register cancel handle BEFORE any await so cancel during zip open works
    if (transferId) {
      this.transferBytes.set(transferId, 0)
      this.activeStreamCopies.set(transferId, abort)
      if (this.pendingCancels.has(transferId)) {
        this.pendingCancels.delete(transferId)
        abort()
        this.activeStreamCopies.delete(transferId)
        this.transferBytes.delete(transferId)
        return { success: false, bytesWritten: 0, error: 'Cancelled' }
      }
    }

    const transferBytesMap = this.transferBytes
    const recordProgress = (n: number): void => {
      if (transferId) transferBytesMap.set(transferId, n)
      onProgress?.(n)
    }

    try {
      const archiveSource = sourcePlugin as {
        extractToLocal?: (
          entryId: string,
          destDir: string,
          destFileName: string,
          onProgress?: (bytesCopied: number, totalBytes?: number) => void,
          signal?: AbortSignal
        ) => Promise<{ success: boolean; bytesWritten: number; error?: string }>
      }

      // Archive → local disk: inflate/unpack straight to dest in blocks.
      // 7z/tar createReadStream extracts the whole member first, so the
      // current-file bar sat at 0% until the copy (instant) finished.
      if (
        sourcePluginId === 'archive' &&
        destPluginId === 'local-filesystem' &&
        typeof archiveSource.extractToLocal === 'function'
      ) {
        const result = await Promise.race([
          archiveSource.extractToLocal(
            sourceEntryId,
            destLocationId,
            destFileName,
            (n) => {
              if (cancelled) return
              bytesCopied = n
              recordProgress(n)
            },
            abortController.signal
          ),
          cancelRace
        ])
        if (cancelled || result.error === 'Cancelled' || String(result.error || '').includes('Cancelled')) {
          return { success: false, bytesWritten: bytesCopied || result.bytesWritten, error: 'Cancelled' }
        }
        const finalBytes = result.bytesWritten || bytesCopied
        recordProgress(finalBytes)
        return result
      }

      // Same plugin on both sides: the destination may BE the source (same id,
      // or an alias of it — symlinked parent, case-insensitive volume, hard
      // link). Copying a file onto itself truncates or replaces it, and a move
      // would then delete "the source". Refuse before anything is opened.
      if (
        sourcePluginId === destPluginId &&
        (await this.isSelfCopy(sourcePlugin, sourceEntryId, destLocationId, destFileName))
      ) {
        return { success: false, bytesWritten: 0, error: SAME_FILE_ERROR }
      }
      if (cancelled) return { success: false, bytesWritten: 0, error: 'Cancelled' }

      readStream = await sourcePlugin.createReadStream(sourceEntryId)
      if (cancelled) {
        ;(readStream as { destroy?: () => void } | null)?.destroy?.()
        return { success: false, bytesWritten: 0, error: 'Cancelled' }
      }
      if (!readStream) {
        return { success: false, bytesWritten: 0, error: `Could not open read stream for ${sourceEntryId}` }
      }

      // Progress transform: count bytes, report often, yield so cancel/IPC run mid-copy.
      // Zip inflate is often a tight sync loop — without setImmediate the UI freezes and
      // cancel never runs until the whole file is done.
      // yauzl often emits multi‑MB chunks in one transform call. Slice them so we
      // can report progress and honor cancel between pieces. Always yield via
      // setImmediate (never wait on 'drain' here — that deadlocks with pipe).
      const PIECE = 256 * 1024
      progressStream = new Transform({
        highWaterMark: PIECE,
        transform(this: Transform, chunk: Buffer, _enc, callback) {
          let offset = 0
          const pump = (): void => {
            if (cancelled || this.destroyed) {
              callback(new Error('Cancelled'))
              return
            }
            if (offset >= chunk.length) {
              callback()
              return
            }
            const end = Math.min(offset + PIECE, chunk.length)
            const piece = chunk.subarray(offset, end)
            offset = end
            bytesCopied += piece.length
            // Always keep pollable counter current (every piece) — renderer polls this.
            if (transferId) transferBytesMap.set(transferId, bytesCopied)
            const now = Date.now()
            const byBytes = bytesCopied - lastReportBytes >= REPORT_EVERY_BYTES
            const byTime = lastReportTime === 0 || now - lastReportTime >= REPORT_EVERY_MS
            if (byBytes || byTime) {
              lastReportBytes = bytesCopied
              lastReportTime = now
              // Push event is best-effort; poll map is authoritative.
              onProgress?.(bytesCopied)
            }
            if (this.destroyed) {
              callback(new Error('Cancelled'))
              return
            }
            this.push(piece)
            setImmediate(pump)
          }
          pump()
        }
      })

      const swallow = (): void => { /* cancel teardown */ }
      progressStream.on('error', swallow)

      // A source that fails (or closes) mid-file never ends the pipe, so the
      // destination would wait forever. Forward the failure downstream — the
      // destination sees a stream error and discards its partial file — and
      // make sure this transfer settles even if a destination ignores it.
      let sourceError: Error | null = null
      let settleSourceError: ((r: CopyResult) => void) | null = null
      const sourceErrorRace = new Promise<CopyResult>((resolve) => {
        settleSourceError = resolve
      })
      const downstream = progressStream
      let writePromise: Promise<CopyResult> | null = null
      const onSourceError = (err: Error): void => {
        if (cancelled || sourceError || transferOver) return
        sourceError = err
        downstream.destroy(err)
        const failed: CopyResult = { success: false, bytesWritten: bytesCopied, error: String(err) }
        const timer = setTimeout(() => settleSourceError?.(failed), SOURCE_ERROR_GRACE_MS)
        const settle = (): void => {
          clearTimeout(timer)
          settleSourceError?.(failed)
        }
        // Prefer to report once the destination has finished cleaning up.
        // (writePromise is still null if the source failed synchronously.)
        setImmediate(() => {
          if (writePromise) writePromise.then(settle, settle)
          else settle()
        })
      }
      ;(readStream as NodeJS.EventEmitter).on('error', onSourceError)
      finished(readStream, { writable: false }, (err) => {
        if (err) onSourceError(err)
      })

      // Destination first so the transform always has a consumer
      writePromise = destPlugin.writeFromStream(destLocationId, destFileName, progressStream)
      readStream.pipe(progressStream)

      const result = await Promise.race([writePromise, cancelRace, sourceErrorRace])

      if (cancelled || result.error === 'Cancelled' || String(result.error || '').includes('Cancelled')) {
        return { success: false, bytesWritten: bytesCopied || result.bytesWritten, error: 'Cancelled' }
      }
      if (sourceError) {
        // Never report success for a file whose source broke off.
        return { success: false, bytesWritten: bytesCopied, error: String(sourceError) }
      }
      const finalBytes = result.bytesWritten || bytesCopied
      recordProgress(finalBytes)
      return result
    } catch (err) {
      if (cancelled || String(err).includes('Cancelled')) {
        return { success: false, bytesWritten: bytesCopied, error: 'Cancelled' }
      }
      return { success: false, bytesWritten: bytesCopied, error: String(err) }
    } finally {
      transferOver = true
      // Release the source if the destination gave up first (write error).
      const src = readStream as { destroy?: () => void; readableEnded?: boolean; destroyed?: boolean } | null
      if (src && !src.readableEnded && !src.destroyed) {
        try {
          src.destroy?.()
        } catch { /* ignore */ }
      }
      if (transferId) {
        this.activeStreamCopies.delete(transferId)
        this.pendingCancels.delete(transferId)
        // Keep last byte count briefly so a final poll can read it, then clear
        const final = this.transferBytes.get(transferId)
        setTimeout(() => {
          if (this.transferBytes.get(transferId) === final) {
            this.transferBytes.delete(transferId)
          }
        }, 2000)
      }
    }
  }
}


export const pluginManager = new PluginManager()
