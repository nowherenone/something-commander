/** Pure helpers for the command line (kept free of React/stores for tests). */

/** Quote a file name/path for the shell only when it needs it. */
export function quoteArg(value: string, windows: boolean): string {
  if (value !== '' && /^[\w@%+=:,./\\-]+$/.test(value)) return value
  if (windows) return `"${value}"`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Append `piece` to the line the way Total Commander does: space-separated, ready for the next word. */
export function appendArg(line: string, piece: string): string {
  const lead = line === '' || /\s$/.test(line) ? '' : ' '
  return `${line}${lead}${piece} `
}

/**
 * `cd` can't be run in a child shell — the directory change dies with it.
 * Returns the argument when the command is a plain `cd` (so the panel can
 * navigate instead), or null for anything else, including `cd x && y`.
 */
export function parseCd(command: string): string | null {
  const m = /^\s*cd(?:\s+(.*))?$/.exec(command)
  if (!m) return null
  let arg = (m[1] || '').trim()
  if (/[;&|<>`$]/.test(arg)) return null
  if (/^\/d\s+/i.test(arg)) arg = arg.replace(/^\/d\s+/i, '') // cmd.exe habit
  const quoted = /^"(.*)"$/.exec(arg) || /^'(.*)'$/.exec(arg)
  if (quoted) arg = quoted[1]
  else arg = arg.replace(/\\ /g, ' ')
  return arg
}

/** Resolve a `cd` argument against the panel directory. Handles `~`, `.`, `..`, and both separator styles. */
export function resolveCdTarget(cwd: string, arg: string, home: string): string {
  if (arg === '' || arg === '~') return home || cwd
  let target = arg
  if (target.startsWith('~/') || target.startsWith('~\\')) target = joinRaw(home, target.slice(2))
  const absolute = /^([a-zA-Z]:[\\/]|[\\/])/.test(target)
  if (!absolute) target = joinRaw(cwd, target)

  const windows = /^[a-zA-Z]:/.test(target) || (target.includes('\\') && !target.includes('/'))
  const sep = windows ? '\\' : '/'
  const drive = /^[a-zA-Z]:/.exec(target)?.[0] ?? ''
  const rest = target.slice(drive.length)
  const out: string[] = []
  for (const part of rest.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `${drive}${sep}${out.join(sep)}`
}

function joinRaw(base: string, tail: string): string {
  if (!base) return tail
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${sep}${tail}`
}
