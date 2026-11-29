/**
 * Location / entry id codec shared by main and renderer.
 *
 * Every plugin has its own id grammar. Several of them use `::`, so a bare
 * `id.includes('::')` says nothing about whether an id is an archive:
 *
 *   local-filesystem   /home/u/a.txt            C:\docs\a.txt
 *   sftp               user@host:22::/home/u/a.txt      (root: `conn::/`)
 *   s3                 conn::pre/fix/a.txt              (dirs end with `/`, root: `conn::`)
 *   smb                user@host/share/dir/a.txt
 *   archive            <archiveRef>::dir/a.txt          (dirs end with `/`, root: `<archiveRef>::`)
 *
 * `<archiveRef>` is a local path, or `<pluginId>:<entryId>` for an archive
 * that lives on another plugin (`sftp:user@host:22::/x.zip`), including
 * `archive:<entryId>` for an archive stored inside another archive.
 *
 * Path decisions must therefore be made per plugin id — that is what the
 * `*Location` helpers below do. No Node imports: the renderer uses this too.
 */

export const ID_SEP = '::'

/** Plugin id whose ids are `<archiveRef>::<internal>`. */
export const ARCHIVE_PLUGIN_ID = 'archive'

const ARCHIVE_EXTENSIONS = [
  '.zip',
  '.jar',
  '.tar',
  '.tar.gz',
  '.tgz',
  '.tar.bz2',
  '.tbz2',
  '.tar.xz',
  '.txz',
  '.7z'
] as const

/** Prefixes marking an archive that is read through another plugin. */
export const REMOTE_ARCHIVE_PREFIXES = ['smb:', 'sftp:', 's3:', 'archive:'] as const

/** Remote prefixes whose own entry ids contain a `conn::path` separator. */
const CONN_SEP_PREFIXES = ['sftp:', 's3:']

const NESTED_PREFIX = 'archive:'

/** True when the path's file name ends with a browsable archive extension. */
export function hasArchiveExtension(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  const slash = Math.max(lower.lastIndexOf('/'), lower.lastIndexOf('\\'))
  const base = slash >= 0 ? lower.slice(slash + 1) : lower
  return ARCHIVE_EXTENSIONS.some((ext) => base.length > ext.length && base.endsWith(ext))
}

export function isRemoteArchiveRef(archiveRef: string): boolean {
  return REMOTE_ARCHIVE_PREFIXES.some((p) => archiveRef.startsWith(p))
}

/** `sftp:conn::/x.zip` → `{ pluginId: 'sftp', entryId: 'conn::/x.zip' }`. */
export function parseRemoteArchiveRef(archiveRef: string): { pluginId: string; entryId: string } {
  const colon = archiveRef.indexOf(':')
  return { pluginId: archiveRef.slice(0, colon), entryId: archiveRef.slice(colon + 1) }
}

/** Build the archive ref for an archive file `entryId` that lives on `pluginId`. */
export function archiveRefFor(pluginId: string, entryId: string): string {
  return pluginId === 'local-filesystem' ? entryId : `${pluginId}:${entryId}`
}

/** Archive-root location id (`<ref>::`) for an archive file on `pluginId`. */
export function archiveRootIdFor(pluginId: string, entryId: string): string {
  return `${archiveRefFor(pluginId, entryId)}${ID_SEP}`
}

/**
 * Split an archive-plugin id into the archive ref and the raw internal path.
 *
 * The boundary is the `::` that follows an archive file name. Each leading
 * `archive:` prefix adds one nesting level, so
 * `archive:/t/a.zip::in/b.zip::x.txt` → [`archive:/t/a.zip::in/b.zip`, `x.txt`],
 * and the `conn::` separator of an sftp/s3 ref is never taken for a boundary.
 */
export function splitArchiveId(locationId: string): [archiveRef: string, internal: string] {
  let rest = locationId
  let depth = 0
  while (rest.startsWith(NESTED_PREFIX)) {
    depth++
    rest = rest.slice(NESTED_PREFIX.length)
  }
  const prefixLen = locationId.length - rest.length

  let pos = 0
  if (CONN_SEP_PREFIXES.some((p) => rest.startsWith(p))) {
    const conn = rest.indexOf(ID_SEP)
    if (conn >= 0) pos = conn + ID_SEP.length
  }

  let need = depth + 1
  let lastBoundary = -1
  for (;;) {
    const idx = rest.indexOf(ID_SEP, pos)
    if (idx < 0) break
    if (hasArchiveExtension(rest.slice(0, idx))) {
      lastBoundary = idx
      if (--need === 0) break
    }
    pos = idx + ID_SEP.length
  }

  if (lastBoundary >= 0) {
    return [
      locationId.slice(0, prefixLen + lastBoundary),
      rest.slice(lastBoundary + ID_SEP.length)
    ]
  }

  // No archive-extension boundary — legacy behaviour: split at the first `::`.
  const first = locationId.indexOf(ID_SEP)
  if (first < 0) return [locationId, '']
  return [locationId.slice(0, first), locationId.slice(first + ID_SEP.length)]
}

// ─── Per-plugin path maths ────────────────────────────────────────────────────

export type LocationStyle = 'local' | 'archive' | 'sftp' | 's3' | 'smb'

const STYLE_BY_PLUGIN: Record<string, LocationStyle> = {
  'local-filesystem': 'local',
  archive: 'archive',
  sftp: 'sftp',
  s3: 's3',
  smb: 'smb'
}

/** Id grammar of a built-in plugin, or null for a plugin we know nothing about. */
export function locationStyle(pluginId: string | undefined | null): LocationStyle | null {
  return (pluginId && STYLE_BY_PLUGIN[pluginId]) || null
}

function segments(rel: string): string[] {
  return rel.split(/[\\/]+/).filter(Boolean)
}

/** Segments of a `/`-separated id tail (sftp / s3 / archive grammar). */
function slashSegments(rel: string): string[] {
  return rel.split('/').filter(Boolean)
}

/**
 * Segments of a relative path produced by a plugin's `enumerateFiles`.
 *
 * Enumerate emits `/`-separated paths, so `/` is the ONLY separator here: a
 * backslash is an ordinary character of a POSIX / SFTP / S3 file name and
 * must not restructure `a\b.txt` into `a/b.txt`. Empty, `.` and `..`
 * segments are rejected outright — they would let a hostile or odd source
 * name (`n/../../etc/x`) escape the destination directory.
 */
export function relativeSegments(relativePath: string): string[] {
  if (relativePath === '') return []
  const segs = relativePath.split('/')
  for (const seg of segs) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new Error(
        `Invalid relative path "${relativePath}": empty, "." and ".." segments are not allowed`
      )
    }
  }
  return segs
}

/** A Windows-style destination cannot hold a name containing a backslash. */
function assertNoBackslash(segs: string[], relativePath: string, where: string): void {
  if (segs.some((seg) => seg.includes('\\'))) {
    throw new Error(
      `The name "${relativePath}" contains a backslash and cannot be represented on ${where}`
    )
  }
}

function splitConn(id: string): [conn: string, rest: string] {
  const sep = id.indexOf(ID_SEP)
  if (sep < 0) return [id, '']
  return [id.slice(0, sep), id.slice(sep + ID_SEP.length)]
}

function localSeparator(dir: string): '\\' | '/' {
  if (/^[A-Za-z]:/.test(dir) || dir.startsWith('\\\\')) return '\\'
  return dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
}

function localStripTrailing(dir: string): string {
  return dir.replace(/[/\\]+$/, '')
}

/**
 * Canonical form of a directory id for `pluginId`, safe to hand to that
 * plugin's `writeFromStream` / `createDirectory` / `readDirectory`:
 *  - sftp: absolute path, no trailing slash (`conn::/`, `conn::/home/u`)
 *  - s3 / archive: prefix with trailing slash (`conn::`, `conn::pre/fix/`)
 *  - smb: no trailing slash
 *  - local: unchanged, except a bare drive (`C:`) becomes its root (`C:\`)
 */
export function canonicalDirLocation(pluginId: string, dirId: string): string {
  switch (locationStyle(pluginId)) {
    case 'local':
      return /^[A-Za-z]:$/.test(dirId) ? `${dirId}\\` : dirId
    case 'sftp': {
      const [conn, rest] = splitConn(dirId)
      return `${conn}${ID_SEP}/${slashSegments(rest).join('/')}`
    }
    case 's3': {
      const [conn, rest] = splitConn(dirId)
      const key = slashSegments(rest).join('/')
      return `${conn}${ID_SEP}${key ? key + '/' : ''}`
    }
    case 'archive': {
      const [ref, internal] = splitArchiveId(dirId)
      const inner = segments(internal).join('/')
      return `${ref}${ID_SEP}${inner ? inner + '/' : ''}`
    }
    case 'smb':
      return dirId.replace(/\/+$/, '')
    default:
      return dirId
  }
}

/**
 * Id of `relativePath` (one or more `/`-separated segments) under directory
 * `dirId` on `pluginId`. `isDirectory` only matters for grammars where
 * directories carry a trailing slash (s3, archive).
 *
 * Throws when the relative path has an empty, `.` or `..` segment, or when a
 * segment contains a backslash and the destination cannot represent it
 * (Windows-style local path, SMB).
 */
export function joinLocation(
  pluginId: string,
  dirId: string,
  relativePath: string,
  isDirectory = false
): string {
  const segs = relativeSegments(relativePath)
  const style = locationStyle(pluginId)
  if (!style) return joinDestId(dirId, relativePath)
  const dir = canonicalDirLocation(pluginId, dirId)
  if (segs.length === 0) return dir
  switch (style) {
    case 'local': {
      const sep = localSeparator(dir)
      if (sep === '\\') assertNoBackslash(segs, relativePath, 'a Windows path')
      return localStripTrailing(dir) + sep + segs.join(sep)
    }
    case 'sftp':
      return (dir.endsWith('/') ? dir : dir + '/') + segs.join('/')
    case 's3':
      return dir + segs.join('/') + (isDirectory ? '/' : '')
    case 'archive':
      // Archive ids tolerate `\` as a separator (Windows-built ids), so a
      // backslash inside a name would be re-split later — refuse it instead.
      assertNoBackslash(segs, relativePath, 'an archive path')
      return dir + segs.join('/') + (isDirectory ? '/' : '')
    case 'smb':
      assertNoBackslash(segs, relativePath, 'an SMB share')
      return `${dir}/${segs.join('/')}`
  }
}

/**
 * Split an entry id into its parent directory id and its name. The parent is
 * directly usable as `destLocationId` for the plugin's `writeFromStream` and
 * as `parentLocationId` for `createDirectory`.
 */
export function splitLocation(pluginId: string, entryId: string): { parent: string; name: string } {
  switch (locationStyle(pluginId)) {
    case 'sftp': {
      const [conn, rest] = splitConn(entryId)
      const segs = slashSegments(rest)
      const name = segs.pop() ?? ''
      return { parent: `${conn}${ID_SEP}/${segs.join('/')}`, name }
    }
    case 's3': {
      const [conn, rest] = splitConn(entryId)
      const segs = slashSegments(rest)
      const name = segs.pop() ?? ''
      return { parent: `${conn}${ID_SEP}${segs.length ? segs.join('/') + '/' : ''}`, name }
    }
    case 'archive': {
      const [ref, internal] = splitArchiveId(entryId)
      const segs = segments(internal)
      const name = segs.pop() ?? ''
      return { parent: `${ref}${ID_SEP}${segs.join('/')}`, name }
    }
    case 'smb': {
      const trimmed = entryId.replace(/\/+$/, '')
      const slash = trimmed.lastIndexOf('/')
      if (slash < 0) return { parent: '', name: trimmed }
      return { parent: trimmed.slice(0, slash), name: trimmed.slice(slash + 1) }
    }
    case 'local':
      return splitLocalPath(entryId)
    default: {
      // Unknown plugin: split at the last separator after any `conn::` head.
      const sep = entryId.lastIndexOf(ID_SEP)
      const headEnd = sep >= 0 ? sep + ID_SEP.length : 0
      const tail = entryId.slice(headEnd)
      const slash = Math.max(tail.lastIndexOf('/'), tail.lastIndexOf('\\'))
      if (slash < 0) return { parent: entryId.slice(0, headEnd), name: tail }
      return {
        parent: entryId.slice(0, headEnd + slash) || entryId.slice(0, 1),
        name: tail.slice(slash + 1)
      }
    }
  }
}

function splitLocalPath(p: string): { parent: string; name: string } {
  // On a POSIX-style path a backslash is part of the name, not a separator.
  const idx =
    localSeparator(p) === '/' && p.includes('/')
      ? p.lastIndexOf('/')
      : Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (idx < 0) return { parent: '', name: p }
  let parent = p.slice(0, idx)
  // Keep filesystem roots usable: "/a" → "/", "C:\a" → "C:\" (a bare "C:" is
  // the drive's *current* directory, not its root).
  if (parent === '' || /^[A-Za-z]:$/.test(parent)) parent += p[idx]
  return { parent, name: p.slice(idx + 1) }
}

/**
 * Plugin-agnostic join used by a *source* plugin's `enumerateFiles`, which is
 * handed a destination directory without being told which plugin owns it.
 * Never uses `path.join` (it rewrites separators and collapses `//`), so ids
 * of sftp / s3 / smb / archive destinations survive on every host OS.
 */
export function joinDestId(destDir: string, relativePath: string): string {
  const segs = relativeSegments(relativePath)
  if (segs.length === 0) return destDir
  if (!destDir) return segs.join('/')
  if (destDir.includes(ID_SEP)) {
    const base = destDir.endsWith('/') || destDir.endsWith(ID_SEP) ? destDir : destDir + '/'
    return base + segs.join('/')
  }
  const sep = localSeparator(destDir)
  if (sep === '\\') assertNoBackslash(segs, relativePath, 'a Windows path')
  return localStripTrailing(destDir) + sep + segs.join(sep)
}

/**
 * `joinDestId` for a source plugin's `enumerateFiles`: never throws. A
 * relative path that cannot be placed (`..` segment, backslash name on a
 * Windows destination, …) yields `''`, and the consumer fails just that item
 * instead of the whole scan.
 */
export function joinDestIdOrEmpty(destDir: string, relativePath: string): string {
  try {
    return joinDestId(destDir, relativePath)
  } catch {
    return ''
  }
}

/**
 * True when a bare id (no `pluginId|` scope) addresses something inside an
 * archive: it has a `::` boundary that closes an archive file name. A plain
 * `includes('::')` would also match a local file literally named `a::b.txt`.
 */
export function isArchiveEntryId(id: string): boolean {
  if (!id.includes(ID_SEP)) return false
  const [ref] = splitArchiveId(id)
  return ref !== id && hasArchiveExtension(ref)
}
