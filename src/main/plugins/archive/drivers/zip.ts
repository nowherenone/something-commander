import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import { Transform, pipeline } from 'stream'
import { promisify } from 'util'
import * as yauzl from 'yauzl'
import type { ArchiveDriver, ArchiveEntry, ExtractProgress } from '../driver'
import type { SourceAccess } from '../plugin-reader'
import { PluginRandomAccessReader } from '../plugin-reader'
import { archiveBasename } from '../utils'

const pipelineAsync = promisify(pipeline)

/** Progress transform: slice large inflate chunks and yield so Electron IPC/UI can run mid-file. */
function createExtractProgressStream(
  relativeName: string,
  fileSize: number,
  getFilesDone: () => number,
  getBytesDone: () => number,
  onProgress?: (p: ExtractProgress) => void,
  isAborted?: () => boolean
): { stream: Transform; getFileBytes: () => number } {
  const PIECE = 256 * 1024
  const REPORT_EVERY_BYTES = 256 * 1024
  const REPORT_EVERY_MS = 50
  let fileBytes = 0
  let lastReportBytes = 0
  let lastReportTime = 0

  const report = (force = false): void => {
    if (!onProgress || isAborted?.()) return
    const now = Date.now()
    const byBytes = fileBytes - lastReportBytes >= REPORT_EVERY_BYTES
    const byTime = lastReportTime === 0 || now - lastReportTime >= REPORT_EVERY_MS
    if (!force && !byBytes && !byTime) return
    lastReportBytes = fileBytes
    lastReportTime = now
    onProgress({
      currentFile: relativeName,
      filesDone: getFilesDone(),
      bytesDone: getBytesDone(),
      currentFileBytes: fileBytes,
      currentFileSize: fileSize
    })
  }

  const stream = new Transform({
    highWaterMark: PIECE,
    transform(this: Transform, chunk: Buffer, _enc, callback) {
      let offset = 0
      const pump = (): void => {
        if (isAborted?.() || this.destroyed) {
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
        fileBytes += piece.length
        report(false)
        if (this.destroyed) {
          callback(new Error('Cancelled'))
          return
        }
        this.push(piece)
        // Yield so webContents.send / renderer paint can run during multi-GB inflate.
        setImmediate(pump)
      }
      pump()
    },
    flush(callback) {
      if (isAborted?.()) {
        callback(new Error('Cancelled'))
        return
      }
      report(true)
      callback()
    }
  })

  return { stream, getFileBytes: () => fileBytes }
}

// ─── Internal ZIP types ────────────────────────────────────────────────────────

interface ZipEntry {
  fileName: string
  uncompressedSize: number
  lastModDate: Date
  isDirectory: boolean
}

interface ZipRebuildEntry extends ZipEntry {
  data: Buffer | null
  newFilePath?: string
}

type ZipTransformer = (entries: ZipRebuildEntry[]) => ZipRebuildEntry[]

// ─── Low-level ZIP helpers ─────────────────────────────────────────────────────

/** Read all ZIP entries via a SourceAccess (random access through any plugin). */
function readZipEntries(source: SourceAccess): Promise<ZipEntry[]> {
  return new Promise((resolve, reject) => {
    const reader = new PluginRandomAccessReader(source.readAt.bind(source))
    yauzl.fromRandomAccessReader(reader, source.totalSize, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(err || new Error('Failed to open zip'))
      const entries: ZipEntry[] = []
      zipfile.readEntry()
      zipfile.on('entry', (entry) => {
        entries.push({
          fileName: entry.fileName,
          uncompressedSize: entry.uncompressedSize,
          lastModDate: entry.getLastModDate(),
          isDirectory: entry.fileName.endsWith('/')
        })
        zipfile.readEntry()
      })
      zipfile.on('end', () => resolve(entries))
      zipfile.on('error', reject)
    })
  })
}

/** Read all ZIP entries AND buffer their content from a local file. Used for the rebuild pattern. */
function readZipEntriesWithData(archivePath: string): Promise<ZipRebuildEntry[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) return reject(err || new Error('Failed to open zip'))
      const result: ZipRebuildEntry[] = []

      const readNext = (): void => { zipfile.readEntry() }

      zipfile.readEntry()
      zipfile.on('entry', (entry) => {
        const meta: ZipEntry = {
          fileName: entry.fileName,
          uncompressedSize: entry.uncompressedSize,
          lastModDate: entry.getLastModDate(),
          isDirectory: entry.fileName.endsWith('/')
        }

        if (meta.isDirectory) {
          result.push({ ...meta, data: null })
          readNext()
          return
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            result.push({ ...meta, data: Buffer.alloc(0) })
            readNext()
            return
          }
          const chunks: Buffer[] = []
          readStream.on('data', (c: Buffer) => chunks.push(c))
          readStream.on('end', () => {
            result.push({ ...meta, data: Buffer.concat(chunks) })
            readNext()
          })
          readStream.on('error', () => {
            result.push({ ...meta, data: Buffer.alloc(0) })
            readNext()
          })
        })
      })

      zipfile.on('end', () => resolve(result))
      zipfile.on('error', reject)
    })
  })
}

/**
 * Rebuild a ZIP by reading all entries (with data), applying a transform,
 * then atomically writing a new file. Every mutating operation uses this pattern
 * because the ZIP format does not support in-place modification.
 */
async function rebuildZip(archivePath: string, transformer: ZipTransformer): Promise<void> {
  const tempPath = archivePath + '.tmp'
  await fs.unlink(tempPath).catch(() => {})

  const existing = await readZipEntriesWithData(archivePath)
  const transformed = transformer(existing)

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const yazl = require('yazl') as typeof import('yazl')
  const outZip = new yazl.ZipFile()
  const writeStream = fsSync.createWriteStream(tempPath)
  outZip.outputStream.pipe(writeStream)

  for (const entry of transformed) {
    const opts = { mtime: entry.lastModDate }
    if (entry.isDirectory) {
      outZip.addEmptyDirectory(entry.fileName.replace(/\/$/, ''), opts)
    } else if (entry.newFilePath) {
      outZip.addFile(entry.newFilePath, entry.fileName, opts)
    } else if (entry.data !== null) {
      outZip.addBuffer(entry.data, entry.fileName, opts)
    }
  }
  outZip.end()

  await new Promise<void>((resolve, reject) => {
    writeStream.on('finish', resolve)
    writeStream.on('error', reject)
    outZip.outputStream.on('error', reject)
  }).catch(async (e) => {
    await fs.unlink(tempPath).catch(() => {})
    throw e
  })

  await fs.rename(tempPath, archivePath)
}

// ─── ZipDriver ─────────────────────────────────────────────────────────────────

export class ZipDriver implements ArchiveDriver {
  readonly extensions = ['.zip', '.jar'] as const
  readonly supportsWrite = true

  async readEntries(source: SourceAccess): Promise<ArchiveEntry[]> {
    const zipEntries = await readZipEntries(source)
    return zipEntries.map((ze) => ({
      path: ze.fileName,
      size: ze.uncompressedSize,
      modifiedAt: ze.lastModDate,
      isDirectory: ze.isDirectory
    }))
  }

  async createReadStream(source: SourceAccess, entryPath: string): Promise<NodeJS.ReadableStream | null> {
    return new Promise((resolve) => {
      const reader = new PluginRandomAccessReader(source.readAt.bind(source))
      yauzl.fromRandomAccessReader(reader, source.totalSize, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
        if (err || !zipfile) { resolve(null); return }
        const closeZip = (): void => { try { zipfile.close() } catch { /* ignore */ } }
        zipfile.readEntry()
        zipfile.on('entry', (entry) => {
          if (entry.fileName === entryPath) {
            zipfile.openReadStream(entry, (streamErr, readStream) => {
              if (streamErr || !readStream) { closeZip(); resolve(null); return }
              // close on end/error/close so cancel (destroy) releases the zip handle
              readStream.on('end', closeZip)
              readStream.on('error', closeZip)
              readStream.on('close', closeZip)
              resolve(readStream)
            })
          } else {
            zipfile.readEntry()
          }
        })
        zipfile.on('end', () => { closeZip(); resolve(null) })
        zipfile.on('error', () => { closeZip(); resolve(null) })
      })
    })
  }

  async extract(
    source: SourceAccess,
    entryPath: string,
    destDir: string,
    onProgress?: (p: ExtractProgress) => void,
    signal?: AbortSignal
  ): Promise<{ success: boolean; error?: string; count: number }> {
    return new Promise((resolve) => {
      const reader = new PluginRandomAccessReader(source.readAt.bind(source))
      yauzl.fromRandomAccessReader(reader, source.totalSize, { lazyEntries: true }, (err, zipfile) => {
        if (err || !zipfile) {
          resolve({ success: false, error: String(err), count: 0 })
          return
        }

        let count = 0
        let bytesDone = 0
        let settled = false
        let activeRead: { destroy?: (e?: Error) => void } | null = null
        let activeWrite: { destroy?: (e?: Error) => void } | null = null
        const finish = (result: { success: boolean; error?: string; count: number }): void => {
          if (settled) return
          settled = true
          resolve(result)
        }
        const isAborted = (): boolean => !!signal?.aborted
        const abortNow = (): void => {
          try {
            activeRead?.destroy?.(new Error('Cancelled'))
          } catch { /* ignore */ }
          try {
            activeWrite?.destroy?.(new Error('Cancelled'))
          } catch { /* ignore */ }
          try {
            zipfile.close()
          } catch { /* ignore */ }
          finish({ success: false, error: 'Cancelled', count })
        }
        if (signal) {
          if (signal.aborted) {
            abortNow()
            return
          }
          signal.addEventListener('abort', abortNow, { once: true })
        }
        const prefix = entryPath || ''
        const isExactFile = prefix !== '' && !prefix.endsWith('/')

        zipfile.readEntry()
        zipfile.on('entry', (entry) => {
          const fileName = entry.fileName
          let destPath: string
          let relativeName: string

          if (isExactFile) {
            if (fileName !== prefix) { zipfile.readEntry(); return }
            relativeName = path.basename(fileName)
            destPath = path.join(destDir, relativeName)
          } else {
            if (prefix && !fileName.startsWith(prefix)) { zipfile.readEntry(); return }
            const relative = prefix ? fileName.slice(prefix.length) : fileName
            if (!relative) { zipfile.readEntry(); return }
            relativeName = relative
            destPath = path.join(destDir, relative)
          }

          if (fileName.endsWith('/')) {
            void fs.mkdir(destPath, { recursive: true }).finally(() => zipfile.readEntry())
            return
          }

          void (async () => {
            try {
              if (isAborted()) return
              await fs.mkdir(path.dirname(destPath), { recursive: true })
              const readStream = await new Promise<NodeJS.ReadableStream | null>((res) => {
                zipfile.openReadStream(entry, (streamErr, rs) => {
                  if (streamErr || !rs) res(null)
                  else res(rs)
                })
              })
              if (!readStream) {
                zipfile.readEntry()
                return
              }
              if (isAborted()) {
                ;(readStream as { destroy?: () => void }).destroy?.()
                return
              }

              const fileSize = entry.uncompressedSize || 0
              // Immediate start report so UI shows the file name before first chunk.
              if (!isAborted()) {
                onProgress?.({
                  currentFile: relativeName,
                  filesDone: count,
                  bytesDone,
                  currentFileBytes: 0,
                  currentFileSize: fileSize
                })
              }

              const { stream: progressStream, getFileBytes } = createExtractProgressStream(
                relativeName,
                fileSize,
                () => count,
                () => bytesDone,
                onProgress,
                isAborted
              )
              const ws = fsSync.createWriteStream(destPath)
              activeRead = readStream as { destroy?: (e?: Error) => void }
              activeWrite = ws
              await pipelineAsync(readStream as NodeJS.ReadableStream, progressStream, ws)
              activeRead = null
              activeWrite = null
              if (isAborted()) return

              const written = getFileBytes()
              count++
              bytesDone += fileSize || written
              onProgress?.({
                currentFile: relativeName,
                filesDone: count,
                bytesDone,
                currentFileBytes: fileSize || written,
                currentFileSize: fileSize || written
              })
              zipfile.readEntry()
            } catch (e) {
              finish({ success: false, error: String(e), count })
              try { zipfile.close() } catch { /* ignore */ }
            }
          })()
        })

        zipfile.on('end', () => finish({ success: true, count }))
        zipfile.on('error', (e) => finish({ success: false, error: String(e), count }))
      })
    })
  }

  async deleteEntries(archivePath: string, paths: string[]): Promise<void> {
    await rebuildZip(archivePath, (entries) =>
      entries.filter((e) =>
        !paths.some((ip) => {
          const dirPrefix = ip.endsWith('/') ? ip : ip + '/'
          return e.fileName === ip || e.fileName.startsWith(dirPrefix)
        })
      )
    )
  }

  async renameEntry(archivePath: string, oldPath: string, newPath: string): Promise<void> {
    await rebuildZip(archivePath, (entries) =>
      entries.map((e) => {
        const isDir = oldPath.endsWith('/')
        if (isDir) {
          if (e.fileName === oldPath) return { ...e, fileName: newPath }
          if (e.fileName.startsWith(oldPath)) {
            return { ...e, fileName: newPath + e.fileName.slice(oldPath.length) }
          }
        } else {
          if (e.fileName === oldPath) return { ...e, fileName: newPath }
        }
        return e
      })
    )
  }

  async moveEntries(archivePath: string, srcPaths: string[], destInternalDir: string): Promise<void> {
    const destPrefix = destInternalDir.endsWith('/') || destInternalDir === ''
      ? destInternalDir
      : destInternalDir + '/'

    await rebuildZip(archivePath, (entries) =>
      entries.map((e) => {
        for (const srcPath of srcPaths) {
          const srcIsDir = srcPath.endsWith('/')
          const srcBase = archiveBasename(srcPath)
          if (srcIsDir) {
            if (e.fileName === srcPath) return { ...e, fileName: destPrefix + srcBase + '/' }
            if (e.fileName.startsWith(srcPath)) {
              return { ...e, fileName: destPrefix + srcBase + '/' + e.fileName.slice(srcPath.length) }
            }
          } else {
            if (e.fileName === srcPath) return { ...e, fileName: destPrefix + srcBase }
          }
        }
        return e
      })
    )
  }

  async addDirectory(archivePath: string, dirPath: string): Promise<void> {
    const fileName = dirPath.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
    await rebuildZip(archivePath, (entries) => {
      if (entries.some((e) => e.fileName === fileName)) return entries
      return [
        ...entries,
        { fileName, uncompressedSize: 0, lastModDate: new Date(), isDirectory: true, data: null }
      ]
    })
  }

  async addFromStream(
    archivePath: string,
    entryPath: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    const incomingTmp = `${archivePath}.${Date.now()}.in.tmp`
    let bytesWritten = 0

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = fsSync.createWriteStream(incomingTmp)
        stream.on('data', (chunk: Buffer) => { bytesWritten += chunk.length })
        stream.pipe(ws)
        ws.on('finish', resolve)
        ws.on('error', reject)
        stream.on('error', reject)
      })

      const archiveExists = await fs.access(archivePath).then(() => true).catch(() => false)

      if (!archiveExists) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const yazl = require('yazl') as typeof import('yazl')
        const outZip = new yazl.ZipFile()
        const outStream = fsSync.createWriteStream(archivePath)
        outZip.outputStream.pipe(outStream)
        outZip.addFile(incomingTmp, entryPath, { mtime: new Date() })
        outZip.end()
        await new Promise<void>((resolve, reject) => {
          outStream.on('finish', resolve)
          outStream.on('error', reject)
        })
      } else {
        await rebuildZip(archivePath, (entries) => {
          const filtered = entries.filter((e) => e.fileName !== entryPath)
          filtered.push({
            fileName: entryPath,
            uncompressedSize: bytesWritten,
            lastModDate: new Date(),
            isDirectory: false,
            data: null,
            newFilePath: incomingTmp
          })
          return filtered
        })
      }
    } catch (err) {
      await fs.unlink(incomingTmp).catch(() => {})
      return { success: false, bytesWritten: 0, error: String(err) }
    }

    await fs.unlink(incomingTmp).catch(() => {})
    return { success: true, bytesWritten }
  }
}
