/**
 * What the user typed into the address bar → the location to ask the plugin
 * for. Pure, so the rules are testable without a panel:
 *  - surrounding whitespace and wrapping quotes are dropped,
 *  - `~` and `~/x` mean the home folder (local panels),
 *  - a relative path is taken from the folder the panel shows — never from
 *    wherever the app process happens to run.
 */
export interface AddressContext {
  pluginId: string
  /** The folder the panel shows; null on the Filesystems page. */
  locationId: string | null
  /** The user's home folder, '' when unknown. */
  home: string
}

const isAbsoluteLocal = (p: string): boolean =>
  p.startsWith('/') || /^[A-Za-z]:([\\/]|$)/.test(p) || p.startsWith('\\\\')

/** Join a relative path onto a local folder, resolving `.` and `..`. */
function joinLocal(base: string, rel: string): string {
  const windows = /^[A-Za-z]:/.test(base) || base.startsWith('\\\\')
  const sep = windows ? '\\' : '/'
  const drive = windows ? (/^[A-Za-z]:/.exec(base)?.[0] ?? '') : ''
  const parts = base
    .slice(drive.length)
    .split(/[\\/]+/)
    .filter(Boolean)
  for (const part of rel.split(/[\\/]+/)) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  if (windows) return `${drive}${sep}${parts.join(sep)}`
  return `/${parts.join('/')}`
}

/** The location to resolve for `input`, or null when there is nothing to open. */
export function resolveAddressInput(input: string, ctx: AddressContext): string | null {
  let text = input.trim()
  if (text.length >= 2 && /^(["']).*\1$/.test(text)) text = text.slice(1, -1).trim()
  if (!text) return null
  // Only local paths have a home folder and a notion of "relative".
  if (ctx.pluginId !== 'local-filesystem') return text

  if (ctx.home && (text === '~' || /^~[\\/]/.test(text))) {
    return text === '~' ? ctx.home : joinLocal(ctx.home, text.slice(2))
  }
  if (isAbsoluteLocal(text)) return text
  if (ctx.locationId === null) return null // nothing to be relative to
  return joinLocal(ctx.locationId, text)
}

/** Parent folder and name of a local path (`/a/b/c.txt` → `/a/b`, `c.txt`). */
export function splitLocalPath(path: string): { dir: string; name: string } | null {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, '') : path
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0) return null
  const name = trimmed.slice(cut + 1)
  if (!name) return null
  let dir = trimmed.slice(0, cut)
  if (dir === '') dir = '/'
  else if (/^[A-Za-z]:$/.test(dir)) dir += '\\'
  return { dir, name }
}
