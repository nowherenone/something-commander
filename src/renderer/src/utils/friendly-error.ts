/**
 * Turn a raw error (often an Electron IPC rejection such as
 * "Error invoking remote method 'plugin:readDirectory': Error: ENOENT: no such
 * file or directory, scandir '/x'") into one plain sentence for a toast.
 */

const CODE_MESSAGES: Record<string, string> = {
  ENOENT: 'Not found',
  EACCES: 'Permission denied',
  EPERM: 'Permission denied',
  ENOTDIR: 'Not a folder',
  EISDIR: 'Is a folder, not a file',
  EEXIST: 'Already exists',
  ENOTEMPTY: 'Folder is not empty',
  ENOSPC: 'No space left on the disk',
  EROFS: 'The location is read-only',
  EBUSY: 'In use by another program',
  ECONNREFUSED: 'Connection refused — the server is not reachable',
  ECONNRESET: 'Connection lost',
  ETIMEDOUT: 'Connection timed out',
  ENOTFOUND: 'Server not found',
  EHOSTUNREACH: 'Server is not reachable'
}

/** The raw text of anything thrown. */
function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message
    if (typeof m === 'string') return m
  }
  return String(err)
}

/** Strip "Error invoking remote method '…':" and leading "Error:" noise. */
export function stripErrorPrefixes(message: string): string {
  let out = message.trim()
  for (;;) {
    const next = out
      .replace(/^Error invoking remote method '[^']*':\s*/i, '')
      .replace(/^(?:Uncaught\s+)?(?:[A-Za-z]*Error):\s*/, '')
      .trim()
    if (next === out) break
    out = next
  }
  return out
}

/**
 * A plain sentence for the user: known errno codes become "Not found: /path",
 * everything else is the message without its technical prefixes.
 */
export function friendlyError(err: unknown): string {
  const stripped = stripErrorPrefixes(rawMessage(err))
  if (!stripped) return 'Something went wrong'

  const code = /\b(E[A-Z]{3,})\b/.exec(stripped)?.[1]
  const sentence = code ? CODE_MESSAGES[code] : undefined
  if (!sentence) return stripped

  // Node puts the path last, in quotes: "…, scandir '/the/path'".
  const quoted = [...stripped.matchAll(/'([^']+)'/g)].map((m) => m[1])
  const path = quoted.length > 0 ? quoted[quoted.length - 1] : ''
  return path ? `${sentence}: ${path}` : sentence
}
