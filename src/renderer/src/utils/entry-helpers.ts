/**
 * Return the file extension including the leading dot, lowercased, or `''` if
 * the name has no extension. `"foo.TXT"` → `".txt"`.
 */
export function getExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  // ".bashrc" is a name, not an extension (same rule as the list's Ext column).
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * Return the file name without its extension. `"foo.tar.gz"` → `"foo.tar"`.
 */
export function getBaseName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/**
 * Name-column text for the file list. Files show the stem only — the Ext
 * column already has the suffix (orthodox commander layout).
 */
export function listName(entry: { name: string; isContainer?: boolean }): string {
  if (entry.isContainer) return entry.name
  return getBaseName(entry.name)
}

/**
 * Ext-column text. Empty for directories (`<DIR>` belongs in Size).
 * Prefers `meta.extension` (no leading dot) when present.
 */
export function listExtension(entry: {
  name: string
  isContainer?: boolean
  meta?: Record<string, unknown>
}): string {
  if (entry.isContainer) return ''
  const fromMeta = entry.meta?.extension
  if (typeof fromMeta === 'string' && fromMeta) {
    return fromMeta.replace(/^\./, '')
  }
  const ext = getExtension(entry.name)
  return ext.startsWith('.') ? ext.slice(1) : ext
}

/**
 * Split a plain (non-archive) filesystem path into its parent directory and
 * its last segment. Handles both `\` and `/` separators. If there is no
 * separator, the whole input is treated as the name and the parent is `''`.
 */
export function splitPathTail(p: string): { parent: string; name: string } {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (idx < 0) return { parent: '', name: p }
  return { parent: p.slice(0, idx), name: p.slice(idx + 1) }
}

/**
 * Normalize a location/entry id for prefix comparison: unify separators and
 * strip trailing slashes (keep archive `::` root suffix intact).
 */
export function normalizeLocationPath(p: string): string {
  if (!p) return ''
  // Preserve archive scheme suffix like `file.zip::` or `file.zip::folder/`
  const sepIdx = p.indexOf('::')
  if (sepIdx >= 0) {
    const archive = p.slice(0, sepIdx).replace(/\\/g, '/')
    let internal = p.slice(sepIdx + 2).replace(/\\/g, '/')
    internal = internal.replace(/\/+$/, '')
    return internal ? `${archive}::${internal}` : `${archive}::`
  }
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

/**
 * True when `child` is the same path as `parent` or a strict descendant.
 * Uses separator-aware prefix matching so `/home/a` does not match `/home/ab`.
 */
export function isSameOrDescendantPath(parent: string, child: string): boolean {
  const p = normalizeLocationPath(parent)
  const c = normalizeLocationPath(child)
  if (!p || !c) return false
  if (c === p) return true
  // Archive root `zip::` — any entry inside that archive is a descendant
  if (p.endsWith('::')) return c.startsWith(p)
  return c.startsWith(p + '/') || c.startsWith(p + '::')
}

/**
 * Whether copy/move of `entries` into `destLocationId` would place a selected
 * folder into itself or one of its subfolders.
 *
 * Only selected *containers* can cause this. Copying files into a subfolder of
 * the current source listing is valid (e.g. left=/work, right=/work/out).
 */
export function wouldCopyIntoSelf(
  entries: ReadonlyArray<{ id: string; isContainer: boolean }>,
  destLocationId: string
): boolean {
  if (!destLocationId) return false
  for (const entry of entries) {
    if (!entry.isContainer) continue
    if (isSameOrDescendantPath(entry.id, destLocationId)) return true
  }
  return false
}

/** Join parent dir + name using the separator style of `dir` (Windows/Unix). */
export function joinLocationPath(dir: string, name: string): string {
  if (!dir) return name
  if (!name) return dir
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
  // Prefer backslash when Windows drive path
  const useSep =
    /\\/.test(dir) && !dir.includes('://') ? '\\' : sep === '\\' ? '\\' : '/'
  const cleaned = dir.replace(/[/\\]+$/, '')
  return cleaned + useSep + name
}

/**
 * Default confirm-dialog destination for copy/move.
 * Single non-container file → full path including file name (rename-on-copy).
 * Otherwise → destination directory only.
 */
export function defaultCopyMoveDestPath(
  destDir: string,
  entries: ReadonlyArray<{ name: string; isContainer: boolean }>
): string {
  if (entries.length === 1 && !entries[0].isContainer) {
    return joinLocationPath(destDir, entries[0].name)
  }
  return destDir
}

export interface ParsedCopyDest {
  /** Directory for enumerate/stream-copy */
  destDir: string
  /** When set, overrides the single-file destination name */
  destFileName?: string
}

/**
 * Parse the confirm-dialog destination field for copy/move.
 * Single-file mode: full path with optional rename; trailing slash = dir only
 * (keep original file name). Multi-item mode: field is the directory.
 */
export function parseCopyMoveDestInput(
  destInput: string,
  options: { isSingleFile: boolean; originalFileName: string }
): ParsedCopyDest {
  const raw = destInput.trim()
  if (!raw) {
    return { destDir: '', destFileName: options.isSingleFile ? options.originalFileName : undefined }
  }

  if (!options.isSingleFile) {
    return { destDir: raw.replace(/[/\\]+$/, '') || raw }
  }

  // Trailing separator → treat as directory, keep original name
  if (/[/\\]$/.test(raw)) {
    return {
      destDir: raw.replace(/[/\\]+$/, ''),
      destFileName: options.originalFileName
    }
  }

  const { parent, name } = splitPathTail(raw)
  if (!parent) {
    // Bare filename → same folder not specified; caller should still have a dir
    return { destDir: '', destFileName: name || options.originalFileName }
  }
  return {
    destDir: parent,
    destFileName: name || options.originalFileName
  }
}

/**
 * Suggested non-conflicting-ish name for "Rename" in the overwrite prompt
 * (F-13): "report.txt" → "report (copy).txt", "archive" → "archive (copy)".
 * Dotfiles (.bashrc) keep their name shape and get the suffix at the end.
 */
export function suggestCopyName(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot > 0) return `${name.slice(0, dot)} (copy)${name.slice(dot)}`
  return `${name} (copy)`
}

// ── Copy / move destination typed by the user ──────────────────────────────

/** How a typed destination is anchored. */
export type DestInputKind = 'empty' | 'absolute' | 'home' | 'bare' | 'relative'

/**
 * Classify what was typed into the copy/move "To" field.
 *  - absolute: `/x`, `C:\x`, `\\server\share`, or a plugin id (`conn::/x`, `sftp://…`)
 *  - home:     `~` or `~/x`
 *  - bare:     a single name with no separator (`notes.txt`)
 *  - relative: anything else (`sub/a.txt`, `../x`, `./y`)
 */
export function classifyDestInput(input: string): DestInputKind {
  const raw = input.trim()
  if (!raw) return 'empty'
  if (raw === '~' || /^~[/\\]/.test(raw)) return 'home'
  if (/^[/\\]/.test(raw) || /^[A-Za-z]:([/\\]|$)/.test(raw)) return 'absolute'
  if (raw.includes('::') || raw.includes('://')) return 'absolute'
  if (raw === '.' || raw === '..') return 'relative'
  if (!/[/\\]/.test(raw)) return 'bare'
  return 'relative'
}

/**
 * Resolve `rel` against the plain filesystem path `base`, collapsing `.` and
 * `..` (never above the root). Keeps the separator style of `base`.
 * `('/a/b', '../c/d.txt')` → `/a/c/d.txt`; `('C:\\a', 'x\\y')` → `C:\a\x\y`.
 */
export function resolveRelativePath(base: string, rel: string): string {
  const win = /^[A-Za-z]:/.test(base) || (base.includes('\\') && !base.includes('/'))
  const sep = win ? '\\' : '/'
  let root = ''
  let rest = base
  const drive = /^[A-Za-z]:/.exec(base)
  if (drive) {
    root = drive[0] + sep
    rest = base.slice(2)
  } else if (/^[/\\]/.test(base)) {
    root = sep
  }
  const out: string[] = rest.split(/[/\\]+/).filter((s) => s !== '')
  for (const seg of rel.split(/[/\\]+/)) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return root + out.join(sep)
}

export interface DestInputContext {
  /** Folder shown in the SOURCE panel (location id) and its plugin. */
  sourceDir: string
  sourcePluginId: string
  /** Folder shown in the TARGET panel (location id) and its plugin. */
  targetDir: string
  targetPluginId: string
  /** Local home directory, for `~`. */
  homeDir?: string
  /** One plain file is being copied/moved (the field may carry a new name). */
  isSingleFile: boolean
}

export type ResolvedDestInput =
  | {
      ok: true
      /** Full destination path / id, without a trailing separator. */
      path: string
      /** Plugin that owns `path`. */
      pluginId: string
      /** The user ended the input with a separator: it names a folder. */
      endsWithSeparator: boolean
    }
  | { ok: false; error: string }

/**
 * Turn the typed destination into a full path, the way Total Commander reads
 * it:
 *  - a full path is used as typed (on the target panel's plugin);
 *  - `~` / `~/x` is the local home folder;
 *  - a bare name for a single file is "this name, in the target panel";
 *  - any other relative path is resolved against the SOURCE panel's folder
 *    (never against the process working directory, where a typed `sub/a.txt`
 *    used to end up).
 */
export function resolveDestInput(input: string, ctx: DestInputContext): ResolvedDestInput {
  const raw = input.trim()
  const endsWithSeparator = /[/\\]$/.test(raw)
  const strip = (p: string): string => {
    const cut = p.replace(/[/\\]+$/, '')
    // Keep roots intact: "/" and "C:\".
    if (cut === '') return p.slice(0, 1)
    if (/^[A-Za-z]:$/.test(cut)) return cut + (p.includes('/') && !p.includes('\\') ? '/' : '\\')
    return cut
  }
  const isPlainPath = (p: string): boolean =>
    (/^[/\\]/.test(p) || /^[A-Za-z]:/.test(p)) && !p.includes('::')

  switch (classifyDestInput(raw)) {
    case 'empty':
      return { ok: false, error: 'Destination path is empty' }
    case 'absolute':
      return { ok: true, path: strip(raw), pluginId: ctx.targetPluginId, endsWithSeparator }
    case 'home': {
      if (!ctx.homeDir) return { ok: false, error: 'The home folder is not available — type a full path' }
      const rest = raw.slice(1)
      return {
        ok: true,
        path: resolveRelativePath(ctx.homeDir, rest),
        pluginId: 'local-filesystem',
        endsWithSeparator
      }
    }
    case 'bare':
      if (ctx.isSingleFile) {
        if (!ctx.targetDir) return { ok: false, error: 'Destination path is empty' }
        return {
          ok: true,
          path: joinLocationPath(ctx.targetDir, raw),
          pluginId: ctx.targetPluginId,
          endsWithSeparator: false
        }
      }
    // A bare name for several items is a folder next to them — fall through.
    // eslint-disable-next-line no-fallthrough
    case 'relative': {
      if (!ctx.sourceDir || !isPlainPath(ctx.sourceDir)) {
        return { ok: false, error: 'Type a full destination path' }
      }
      return {
        ok: true,
        path: resolveRelativePath(ctx.sourceDir, raw),
        pluginId: ctx.sourcePluginId,
        endsWithSeparator
      }
    }
  }
}

/** Why `name` cannot be used as a single file / folder name, or null. */
export function invalidEntryNameReason(name: string): string | null {
  const n = name.trim()
  if (!n) return 'The name is empty'
  if (n === '.' || n === '..') return `"${n}" is not a valid name`
  // "\\" is an ordinary character in POSIX names; only Windows forbids it.
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.platform)
  if (n.includes('/') || (isWindows && n.includes('\\'))) {
    return isWindows ? 'A name cannot contain "/" or "\\"' : 'A name cannot contain "/"'
  }
  return null
}
