/**
 * Archive locations use `::` to separate the archive file path from the path
 * *inside* the archive. Example: `D:\backup\archive.zip::folder/file.txt`.
 *
 * These helpers centralize that convention so callers don't re-implement the
 * splitting logic with subtle differences (windows vs. posix slashes, leading
 * slash in the internal part, etc.).
 */

import {
  canonicalDirLocation,
  isRemoteArchiveRef,
  parseRemoteArchiveRef,
  splitArchiveId,
  splitLocation
} from '@shared/location-id'

const SEP = '::'

export function isArchivePath(locationId: string): boolean {
  return locationId.includes(SEP)
}

export interface ArchivePathParts {
  /** Path to the archive file itself (e.g. `D:\a\archive.zip`). */
  archive: string
  /** Internal path inside the archive with `/` separators, no leading slash. */
  internal: string
}

export function parseArchivePath(locationId: string): ArchivePathParts {
  const [archive, internal] = parseArchiveLocationParts(locationId)
  return { archive, internal }
}

/**
 * Split an archive location id into archive file path + internal path.
 * Handles remote refs like `sftp:conn::remote/file.zip::folder/`.
 */
export function parseArchiveLocation(locationId: string): ArchivePathParts {
  const [archive, internal] = parseArchiveLocationParts(locationId)
  return { archive, internal }
}

function parseArchiveLocationParts(locationId: string): [string, string] {
  // Boundary detection (remote `sftp:conn::…`, nested `archive:…` refs) lives
  // in the shared codec so main and renderer cannot drift apart.
  const [archive, internal] = splitArchiveId(locationId)
  return [archive, internal.replace(/\\/g, '/').replace(/^\//, '')]
}

/**
 * Where "go up" leads when leaving the root of an archive: the directory
 * that holds the archive file, on the plugin that owns it. Works for local
 * archives, archives on sftp / s3 / smb (whose own ids contain `::` or none
 * at all) and archives nested inside another archive.
 */
export function archiveExitTarget(
  locationId: string
): { pluginId: string; locationId: string | null } | null {
  const { archive } = parseArchivePath(locationId)
  if (!archive) return null
  const owner = isRemoteArchiveRef(archive)
    ? parseRemoteArchiveRef(archive)
    : { pluginId: 'local-filesystem', entryId: archive }
  const { parent } = splitLocation(owner.pluginId, owner.entryId)
  return {
    pluginId: owner.pluginId,
    locationId: parent ? canonicalDirLocation(owner.pluginId, parent) : null
  }
}

export function joinArchivePath(archive: string, internal: string): string {
  const cleaned = internal.replace(/\\/g, '/').replace(/^\//, '')
  return `${archive}${SEP}${cleaned}`
}

/**
 * Split a full archive destination into (directory-inside-archive, filename).
 * Used when a copy's destination is a file path and we need to place it at
 * `archive::dir/filename`.
 */
export function toArchivePathForInternalFile(destPath: string): {
  destDir: string
  destFileName: string
} {
  const { archive, internal } = parseArchivePath(destPath)
  const lastSlash = internal.lastIndexOf('/')
  if (lastSlash >= 0) {
    return {
      destDir: joinArchivePath(archive, internal.slice(0, lastSlash)),
      destFileName: internal.slice(lastSlash + 1)
    }
  }
  return {
    destDir: `${archive}${SEP}`,
    destFileName: internal
  }
}

export { SEP as ARCHIVE_PATH_SEP }
