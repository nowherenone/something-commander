import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import * as tar from 'tar'
import type { ArchiveDriver, ArchiveEntry } from '../driver'
import type { SourceAccess } from '../plugin-reader'

// ─── Shared read logic ─────────────────────────────────────────────────────────

/**
 * The path the rest of the app uses for a tar member. `tar czf x.tgz .`
 * stores every member as `./name`; without this the panel showed one folder
 * called "." holding the real content. Leading `./` (repeated), leading `/`
 * and backslashes are folded away; the root entry itself (`.` / `./`) is ''.
 */
export function normalizeTarPath(raw: string): string {
  let p = raw.replace(/\\/g, '/')
  for (;;) {
    if (p.startsWith('./')) p = p.slice(2)
    else if (p.startsWith('/')) p = p.slice(1)
    else break
  }
  return p === '.' ? '' : p
}

/** Read TAR entries by piping the source stream into tar.list(). */
async function tarReadEntries(source: SourceAccess): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = []
  const listStream = tar.list({
    onentry: (entry) => {
      const isDir = entry.type === 'Directory' || entry.path.endsWith('/')
      const clean = normalizeTarPath(entry.path)
      if (!clean) return // the archive root ("./") is not an entry
      const entryPath = isDir && !clean.endsWith('/') ? clean + '/' : clean
      entries.push({
        path: entryPath,
        size: entry.size ?? 0,
        modifiedAt: entry.mtime ?? new Date(),
        isDirectory: isDir
      })
    }
  })
  const readStream = source.createReadStream()
  await new Promise<void>((resolve, reject) => {
    readStream.pipe(listStream)
    listStream.on('end', resolve)
    listStream.on('error', reject)
    readStream.on('error', reject)
  })
  return entries
}

/** Extract a single file from a TAR (not the whole archive) then stream it. */
async function tarCreateReadStream(source: SourceAccess, entryPath: string): Promise<NodeJS.ReadableStream | null> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-tar-one-'))
  try {
    const result = await tarExtract(source, entryPath, tmpDir)
    if (!result.success) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
      return null
    }
    const extracted = path.join(tmpDir, ...entryPath.split('/').filter(Boolean))
    try {
      await fs.access(extracted)
    } catch {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
      return null
    }
    const stream = fsSync.createReadStream(extracted, { highWaterMark: 256 * 1024 })
    const cleanup = (): void => {
      void fs.rm(tmpDir, { recursive: true, force: true })
    }
    stream.on('close', cleanup)
    stream.on('error', cleanup)
    return stream
  } catch {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    return null
  }
}

/** Extract entries from a TAR to a local destination directory. */
async function tarExtract(
  source: SourceAccess,
  entryPath: string,
  destDir: string,
  onProgress?: (p: {
    currentFile: string
    filesDone: number
    bytesDone: number
    currentFileBytes?: number
    currentFileSize?: number
  }) => void,
  signal?: AbortSignal
): Promise<{ success: boolean; error?: string; count: number }> {
  try {
    if (signal?.aborted) return { success: false, error: 'Cancelled', count: 0 }
    await fs.mkdir(destDir, { recursive: true })
    // Members are matched by their normalized path: the archive may store
    // them as "./name" while the app addresses them as "name".
    const filter = entryPath
      ? entryPath.endsWith('/')
        ? (p: string): boolean => {
            const n = normalizeTarPath(p)
            return n.startsWith(entryPath) || n + '/' === entryPath
          }
        : (p: string): boolean => normalizeTarPath(p) === entryPath
      : undefined

    const isSingleFile = !!entryPath && !entryPath.endsWith('/')
    const destFile = isSingleFile
      ? path.join(destDir, ...entryPath.replace(/\\/g, '/').split('/').filter(Boolean))
      : ''

    let count = 0
    let bytesDone = 0
    let currentFileSize = 0
    let pollTimer: ReturnType<typeof setInterval> | null = null
    if (onProgress && isSingleFile) {
      pollTimer = setInterval(() => {
        void fs.stat(destFile).then(
          (st) => {
            onProgress({
              currentFile: entryPath,
              filesDone: count,
              bytesDone,
              currentFileBytes: st.size,
              currentFileSize: currentFileSize || st.size
            })
          },
          () => {
            /* not created yet */
          }
        )
      }, 80)
    }

    const extractStream = tar.extract({
      cwd: destDir,
      filter,
      onentry: (entry) => {
        const isDir = entry.type === 'Directory' || entry.path.endsWith('/')
        if (isDir) return
        currentFileSize = entry.size ?? 0
        if (!isSingleFile) {
          count++
          bytesDone += currentFileSize
        }
        onProgress?.({
          currentFile: entry.path,
          filesDone: isSingleFile ? 0 : count,
          bytesDone,
          currentFileBytes: 0,
          currentFileSize
        })
      }
    })
    const readStream = source.createReadStream()
    const abortTar = (): void => {
      try {
        ;(readStream as { destroy?: (e?: Error) => void }).destroy?.(new Error('Cancelled'))
      } catch { /* ignore */ }
      try {
        ;(extractStream as { destroy?: (e?: Error) => void }).destroy?.(new Error('Cancelled'))
      } catch { /* ignore */ }
    }
    if (signal) {
      if (signal.aborted) abortTar()
      else signal.addEventListener('abort', abortTar, { once: true })
    }
    try {
      await new Promise<void>((resolve, reject) => {
        readStream.pipe(extractStream)
        extractStream.on('end', resolve)
        extractStream.on('error', reject)
        readStream.on('error', reject)
      })
    } finally {
      if (pollTimer) clearInterval(pollTimer)
    }
    if (signal?.aborted) return { success: false, error: 'Cancelled', count }

    if (isSingleFile) {
      let written = 0
      try {
        written = (await fs.stat(destFile)).size
      } catch {
        written = currentFileSize
      }
      count = 1
      bytesDone = written
      onProgress?.({
        currentFile: entryPath,
        filesDone: 1,
        bytesDone: written,
        currentFileBytes: written,
        currentFileSize: currentFileSize || written
      })
    }

    return { success: true, count }
  } catch (err) {
    return { success: false, error: String(err), count: 0 }
  }
}

/**
 * Why a tar cannot be unpacked and repacked without losing something, or
 * null when it can. Only plain files, directories and symlinks survive the
 * round trip; a member that would land outside the scratch folder is refused
 * as well.
 */
async function tarRewriteProblem(archivePath: string): Promise<string | null> {
  let problem: string | null = null
  await tar.list({
    file: archivePath,
    onentry: (entry) => {
      if (problem) return
      const type = String(entry.type)
      if (type !== 'File' && type !== 'OldFile' && type !== 'Directory' && type !== 'SymbolicLink') {
        problem = `it contains "${entry.path}" (${type}), which cannot be preserved`
        return
      }
      const clean = normalizeTarPath(entry.path)
      if (clean.split('/').includes('..')) {
        problem = `it contains "${entry.path}", which points outside the archive`
      }
    }
  })
  return problem
}

function isGzipTar(archivePath: string): boolean {
  const lower = archivePath.toLowerCase()
  return lower.endsWith('.tar.gz') || lower.endsWith('.tgz')
}

/**
 * Change a tar by unpacking it into a scratch folder, letting `mutate` edit
 * that folder, and packing it again. Everything that was in the archive is
 * kept — empty directories included — and the new archive replaces the old
 * one only after it was written completely (temp file + rename), so a failure
 * leaves the original untouched. Refuses when a faithful rewrite is impossible.
 */
async function rewriteTar(
  archivePath: string,
  mutate: (scratchDir: string) => Promise<void>
): Promise<void> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-taradd-'))
  const tmpArchive = `${archivePath}.${process.pid}.${Date.now()}.tmp`
  try {
    const archiveExists = await fs.access(archivePath).then(() => true).catch(() => false)
    if (archiveExists) {
      const problem = await tarRewriteProblem(archivePath)
      if (problem) {
        throw new Error(`This archive cannot be changed safely: ${problem}. Unpack it, change the files and pack it again.`)
      }
      await tar.extract({ file: archivePath, cwd: tmpDir })
    }

    await mutate(tmpDir)

    // Top-level names: tar walks each directory itself, so nested and EMPTY
    // directories are written too (listing only files lost them).
    const top = await fs.readdir(tmpDir)
    if (top.length === 0) return
    await tar.c({ file: tmpArchive, cwd: tmpDir, gzip: isGzipTar(archivePath), portable: false }, top)
    await fs.rename(tmpArchive, archivePath)
  } finally {
    await fs.unlink(tmpArchive).catch(() => {})
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** `entryPath` as a location inside `scratchDir`; throws when it would escape it. */
function scratchTarget(scratchDir: string, entryPath: string): string {
  const parts = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '..' || p === '.')) {
    throw new Error(`Invalid name: ${entryPath}`)
  }
  return path.join(scratchDir, ...parts)
}

// ─── TarDriver (.tar, .tar.gz, .tgz) — writable ───────────────────────────────

export class TarDriver implements ArchiveDriver {
  readonly extensions = ['.tar', '.tar.gz', '.tgz'] as const
  readonly supportsWrite = true

  readEntries = tarReadEntries
  createReadStream = tarCreateReadStream
  extract = tarExtract

  async addFromStream(
    archivePath: string,
    entryPath: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    try {
      let bytesWritten = 0
      await rewriteTar(archivePath, async (scratchDir) => {
        const destFile = scratchTarget(scratchDir, entryPath)
        await fs.mkdir(path.dirname(destFile), { recursive: true })
        bytesWritten = await new Promise<number>((resolve, reject) => {
          let bytes = 0
          const dest = fsSync.createWriteStream(destFile)
          stream.on('data', (chunk: Buffer) => { bytes += chunk.length })
          stream.on('error', reject)
          dest.on('error', reject)
          dest.on('finish', () => resolve(bytes))
          stream.pipe(dest)
        })
      })
      return { success: true, bytesWritten }
    } catch (err) {
      // The incoming stream must not be left dangling when the archive was refused.
      ;(stream as { resume?: () => void }).resume?.()
      return { success: false, bytesWritten: 0, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async addDirectory(archivePath: string, dirPath: string): Promise<void> {
    await rewriteTar(archivePath, async (scratchDir) => {
      await fs.mkdir(scratchTarget(scratchDir, dirPath), { recursive: true })
    })
  }
}

// ─── TarReadOnlyDriver (.tar.bz2, .tar.xz, etc.) — read-only ─────────────────
// node-tar does not natively write bzip2 or xz compressed archives.

export class TarReadOnlyDriver implements ArchiveDriver {
  readonly extensions = ['.tar.bz2', '.tbz2', '.tar.xz', '.txz'] as const
  readonly supportsWrite = false

  readEntries = tarReadEntries
  createReadStream = tarCreateReadStream
  extract = tarExtract
}
