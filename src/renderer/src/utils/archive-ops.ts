import { archiveRootIdFor } from '@shared/location-id'

/**
 * Id construction for Pack (Alt+F5) and Unpack (Alt+F9).
 *
 * An archive's location id must say which plugin the archive file lives on:
 * a local file is just its path, anything else is `<pluginId>:<entryId>`.
 * Dropping that prefix made the archive plugin treat an sftp / smb / s3 id
 * as a local relative path.
 */

const PLUGIN_LABELS: Record<string, string> = {
  sftp: 'SFTP',
  smb: 'SMB',
  s3: 'S3',
  archive: 'another archive'
}

export type PackTarget =
  | { ok: true; destinationLocationId: string }
  | { ok: false; error: string }

/**
 * Destination for packing into the archive file `archivePath` on
 * `destPluginId`. Archives can only be written on the local filesystem — the
 * archive plugin has no way to build one on a remote or inside another
 * archive — so anything else is refused up front with a clear message.
 */
export function resolvePackTarget(archivePath: string, destPluginId: string): PackTarget {
  const trimmed = archivePath.trim()
  if (!trimmed) return { ok: false, error: 'Archive path is empty' }
  if (destPluginId !== 'local-filesystem') {
    const where = PLUGIN_LABELS[destPluginId] ?? `"${destPluginId}"`
    return {
      ok: false,
      error: `Cannot create an archive on ${where} — pack into a local folder, then copy the archive there`
    }
  }
  return { ok: true, destinationLocationId: archiveRootIdFor(destPluginId, trimmed) }
}

/**
 * Turn selected archive *files* on `sourcePluginId` into archive-root
 * entries for the archive plugin (`<ref>::`), ready to be copied out.
 */
export function toArchiveRootEntries<T extends { id: string }>(
  entries: readonly T[],
  sourcePluginId: string
): T[] {
  return entries.map((e) => ({ ...e, id: archiveRootIdFor(sourcePluginId, e.id) }))
}
