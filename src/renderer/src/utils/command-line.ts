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

/**
 * A `cd` whose argument only the shell can work out (`cd $HOME`,
 * `cd "$XDG_DATA_HOME/x"`, `cd ~user`). Returns the raw argument text, or
 * null for anything else — including a plain `cd dir` (see parseCd) and a
 * compound command like `cd x && make`, which is a normal command.
 */
export function parseShellCd(command: string): string | null {
  const m = /^\s*cd\s+(.+?)\s*$/.exec(command)
  if (!m) return null
  const arg = m[1]
  if (/[;&|<>\n]/.test(arg)) return null
  if (!/[$`]|^~[^/\\]/.test(arg)) return null
  return arg
}

/** The command that makes the shell resolve a `cd` argument and print where it ended up. */
export function shellCdProbe(arg: string, windows: boolean): string {
  return windows ? `Set-Location ${arg}; (Get-Location).Path` : `cd ${arg} && pwd`
}

/** What a finished command has to say, as the command line shows it. */
export interface CommandOutcome {
  /** Text for the output drawer; '' when there is nothing to show. */
  text: string
  /** Marks the drawer as "Failed". */
  isError: boolean
  /** One-line status for a toast when there is no drawer to carry it. */
  notice: string | null
}

export interface CommandResultLike {
  stdout: string
  stderr: string
  code: number
  cancelled?: boolean
  signal?: string
  truncated?: boolean
  spawnError?: string
}

/**
 * Turn a command result into what the user reads. A cancel is "Cancelled", a
 * capped output says it was capped, a shell that would not start says why —
 * none of them is reported as a mysterious "exited with code 1".
 */
export function describeCommandResult(result: CommandResultLike): CommandOutcome {
  const body = (result.stdout + result.stderr).replace(/\s+$/, '')
  const notes: string[] = []
  let notice: string | null = null
  let isError = false

  if (result.truncated) notes.push('[output truncated — only the first 1 MB is shown]')

  if (result.spawnError) {
    notice = `Could not start the shell: ${result.spawnError}`
    notes.push(`[${notice}]`)
    isError = true
  } else if (result.cancelled) {
    notice = 'Command cancelled'
    notes.push('[cancelled]')
  } else if (result.signal) {
    notice = `Command was terminated (${result.signal})`
    notes.push(`[terminated by ${result.signal}]`)
    isError = true
  } else if (result.code !== 0) {
    notice = `Command exited with code ${result.code}`
    if (body) notes.push(`[exit code ${result.code}]`)
    isError = true
  }

  // Notes only ride along when there is output to attach them to — a silent
  // failure is a toast, not a drawer with one bracketed line.
  const showNotes = body !== '' || result.truncated
  const text = showNotes ? [body, ...notes].filter(Boolean).join('\n') : ''
  return { text, isError, notice: text ? null : notice }
}
