import * as path from 'path'
import * as fs from 'fs/promises'
import type { Entry, ReadDirectoryResult } from '@shared/types'
import type { ArchiveEntry } from './driver'
import {
  isRemoteArchiveRef,
  joinDestIdOrEmpty,
  parseRemoteArchiveRef,
  splitArchiveId
} from '@shared/location-id'

// ─── Extension detection ───────────────────────────────────────────────────────

/** Compound extensions that must be checked before the simple path.extname() fallback. */
const COMPOUND_EXTS = ['.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst', '.tar.lz4'] as const

/** Aliases that normalize to canonical compound extensions. */
const EXT_ALIASES: Record<string, string> = {
  '.tgz':  '.tar.gz',
  '.tbz2': '.tar.bz2',
  '.txz':  '.tar.xz',
}

/**
 * Return the effective archive extension for a file path.
 * Handles compound extensions (.tar.gz etc.) and known aliases (.tgz etc.).
 */
export function getArchiveExtension(filePath: string): string {
  const lower = filePath.toLowerCase()
  const simple = path.extname(lower)
  if (EXT_ALIASES[simple]) return EXT_ALIASES[simple]
  for (const ext of COMPOUND_EXTS) {
    if (lower.endsWith(ext)) return ext
  }
  return simple
}

/** Archive types people expect to enter with Enter but no driver can read. */
const UNSUPPORTED_ARCHIVES: Record<string, string> = {
  '.rar': 'RAR', '.cab': 'CAB', '.iso': 'ISO', '.arj': 'ARJ', '.lzh': 'LZH', '.lha': 'LZH',
  '.ace': 'ACE', '.zst': 'Zstandard', '.tar.zst': 'Zstandard', '.tar.lz4': 'LZ4',
  '.gz': 'Gzip', '.bz2': 'Bzip2', '.xz': 'XZ', '.z': 'Compress', '.cpio': 'CPIO',
  '.deb': 'DEB', '.rpm': 'RPM', '.dmg': 'DMG', '.wim': 'WIM'
}

/**
 * "RAR", "ISO"… when `filePath` looks like an archive this app has no driver
 * for; null for supported archives and for ordinary files. `supported` are
 * the extensions the registered drivers handle.
 */
export function unsupportedArchiveKind(
  filePath: string,
  supported: ReadonlySet<string> = SUPPORTED_BY_DEFAULT
): string | null {
  const ext = getArchiveExtension(filePath)
  if (supported.has(ext)) return null
  return UNSUPPORTED_ARCHIVES[ext] ?? null
}

/** Extensions the built-in drivers read (zip, tar family, 7z). */
const SUPPORTED_BY_DEFAULT: ReadonlySet<string> = new Set([
  '.zip', '.jar', '.tar', '.tar.gz', '.tar.bz2', '.tar.xz', '.7z'
])

// ─── Location parsing ──────────────────────────────────────────────────────────

/**
 * Check if an archive path references a remote source plugin.
 * e.g. "smb:connId::remote/path/file.zip" → true
 */
export function isRemoteArchivePath(archivePath: string): boolean {
  return isRemoteArchiveRef(archivePath)
}

/**
 * Parse a remote archive path into plugin ID and entry ID.
 * e.g. "smb:connId::remote/path/file.zip" → { pluginId: "smb", entryId: "connId::remote/path/file.zip" }
 */
export function parseRemoteRef(archivePath: string): { pluginId: string; entryId: string } {
  return parseRemoteArchiveRef(archivePath)
}

/**
 * Split a locationId of the form "archivePath::internalPath" into its parts.
 * Remote ("sftp:conn::/dir/file.zip::src/") and nested
 * ("archive:/t/a.zip::in/b.zip::src/") refs split at the `::` that closes the
 * archive file name — see splitArchiveId in @shared/location-id.
 */
export function parseLocation(locationId: string): [string, string] {
  return splitArchiveId(locationId)
}

// ─── Internal path helpers ─────────────────────────────────────────────────────

/** Return the basename of an archive-internal path (forward-slash, may end with /). */
export function archiveBasename(internalPath: string): string {
  const noTrailing = internalPath.replace(/\/$/, '')
  const lastSlash = noTrailing.lastIndexOf('/')
  return lastSlash >= 0 ? noTrailing.slice(lastSlash + 1) : noTrailing
}

/** Absolute path a driver would write for `internalPath` under `destDir`. */
export function extractedDestPath(destDir: string, internalPath: string): string {
  const parts = internalPath.replace(/\\/g, '/').split('/').filter(Boolean)
  return path.join(destDir, ...parts)
}

/** Remove empty directories from `fromDir` up to (but not including) `stopDir`. */
export async function removeEmptyParents(fromDir: string, stopDir: string): Promise<void> {
  let current = fromDir
  const stop = path.resolve(stopDir)
  while (current && path.resolve(current) !== stop) {
    try {
      const leftover = await fs.readdir(current)
      if (leftover.length > 0) return
      await fs.rmdir(current)
    } catch {
      return
    }
    current = path.dirname(current)
  }
}

/** Return the parent directory of an archive-internal path, with trailing slash. */
export function archiveDirname(internalPath: string): string {
  const noTrailing = internalPath.replace(/\/$/, '')
  const lastSlash = noTrailing.lastIndexOf('/')
  return lastSlash >= 0 ? noTrailing.slice(0, lastSlash + 1) : ''
}

/**
 * Join a destination path (which may be archive::internal or a local dir)
 * with a relative path, using forward slashes for archive paths.
 */
export function joinDestPath(destDir: string, relativePath: string): string {
  return joinDestIdOrEmpty(destDir, relativePath)
}

// ─── Directory listing ─────────────────────────────────────────────────────────

/**
 * Build a ReadDirectoryResult from a flat list of ArchiveEntry objects.
 * This is format-agnostic: all drivers produce ArchiveEntry[], and this
 * function converts that into the panel's Entry[] with virtual directories.
 */
export function buildDirectoryListing(
  archivePath: string,
  internalPath: string,
  allEntries: ArchiveEntry[]
): ReadDirectoryResult {
  const prefix = internalPath || ''
  const seenDirs = new Set<string>()
  const entries: Entry[] = []

  for (const ae of allEntries) {
    if (!ae.path.startsWith(prefix)) continue
    const relative = ae.path.slice(prefix.length)
    if (!relative || relative === '/') continue

    const parts = relative.split('/').filter(Boolean)
    if (parts.length === 0) continue

    if (parts.length === 1 && !ae.isDirectory) {
      const ext = path.extname(parts[0]).slice(1).toLowerCase()
      entries.push({
        id: `${archivePath}::${prefix}${parts[0]}`,
        name: parts[0],
        isContainer: false,
        size: ae.size,
        modifiedAt: ae.modifiedAt.getTime(),
        mimeType: '',
        iconHint: 'file',
        meta: { extension: ext, archivePath },
        attributes: { readonly: false, hidden: false, symlink: false }
      })
    } else {
      const dirName = parts[0]
      if (!seenDirs.has(dirName)) {
        seenDirs.add(dirName)
        entries.push({
          id: `${archivePath}::${prefix}${dirName}/`,
          name: dirName,
          isContainer: true,
          size: -1,
          modifiedAt: ae.modifiedAt.getTime(),
          mimeType: 'inode/directory',
          iconHint: 'folder',
          meta: { archivePath },
          attributes: { readonly: false, hidden: false, symlink: false }
        })
      }
    }
  }

  const archiveName = path.basename(archivePath)
  const displayPath = internalPath ? `[${archiveName}]/${internalPath}` : `[${archiveName}]`
  const parentId = internalPath
    ? `${archivePath}::${internalPath.replace(/[^/]+\/$/, '')}`
    : null

  return { entries, location: displayPath, parentId }
}
