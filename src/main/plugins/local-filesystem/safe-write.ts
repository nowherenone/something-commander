import * as fs from 'fs/promises'
import type { Stats } from 'fs'
import * as path from 'path'

export const SAME_FILE_ERROR = 'Source and destination are the same file'

/**
 * True when two local paths address the same file or directory — also through
 * a symlinked parent, a symlink to the file itself, a hard link, or different
 * spellings on a case-insensitive volume. Symlinks are followed on both sides.
 */
export async function sameLocalFile(a: string, b: string): Promise<boolean> {
  if (path.resolve(a) === path.resolve(b)) return true
  try {
    const [sa, sb] = await Promise.all([
      fs.stat(a, { bigint: true }),
      fs.stat(b, { bigint: true })
    ])
    if (sa.ino !== 0n || sb.ino !== 0n) return sa.dev === sb.dev && sa.ino === sb.ino
  } catch {
    return false // one side does not exist (or is unreadable): not the same file
  }
  // No usable inode numbers (some Windows / network volumes): compare real paths.
  try {
    const [ra, rb] = await Promise.all([fs.realpath(a), fs.realpath(b)])
    return ra === rb
  } catch {
    return false
  }
}

/** Stable identity of whatever `p` resolves to (`dev:ino`), or undefined. */
export async function localFileId(p: string): Promise<string | undefined> {
  try {
    const st = await fs.stat(p, { bigint: true })
    return st.ino !== 0n ? `${st.dev}:${st.ino}` : undefined
  } catch {
    return undefined
  }
}

function errno(code: string, syscall: string, target: string, text: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`${code}: ${text}, ${syscall} '${target}'`)
  err.code = code
  err.syscall = syscall
  err.path = target
  return err
}

/**
 * Decide where an overwrite of `destPath` must really land.
 *  - a symlink is written THROUGH (the link stays, its target gets the data);
 *  - an existing directory or a read-only file is refused (EISDIR / EACCES),
 *    exactly as a plain in-place open-for-write would have refused it.
 * `existing` is null when nothing is there yet.
 */
export async function resolveOverwriteTarget(
  destPath: string
): Promise<{ target: string; existing: Stats | null }> {
  let target = destPath
  let existing: Stats | null = null
  const lst = await fs.lstat(destPath).catch(() => null)
  if (lst?.isSymbolicLink()) {
    try {
      target = await fs.realpath(destPath)
      existing = await fs.stat(target)
    } catch {
      // Dangling link: create the file it points at, keep the link.
      const linkText = await fs.readlink(destPath)
      target = path.resolve(path.dirname(destPath), linkText)
      existing = await fs.stat(target).catch(() => null)
    }
  } else {
    existing = lst
  }
  if (existing?.isDirectory()) {
    throw errno('EISDIR', 'open', target, 'illegal operation on a directory')
  }
  if (existing) {
    try {
      await fs.access(target, fs.constants.W_OK)
    } catch {
      throw errno('EACCES', 'open', target, 'permission denied')
    }
  }
  return { target, existing }
}

let tempCounter = 0

/** Unique sibling name for a temp file that will be renamed onto `target`. */
export function tempSiblingPath(target: string): string {
  const unique = `${process.pid}-${Date.now().toString(36)}-${(tempCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`
  return `${target}.sc-part-${unique}`
}
