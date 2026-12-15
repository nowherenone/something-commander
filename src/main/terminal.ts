/**
 * Runs a command line in a new window of the user's own terminal, opened in
 * the panel's folder. The window stays open on a live shell afterwards.
 * No Electron imports — the argument building is unit-tested directly.
 */
import { spawn } from 'child_process'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { detectShellKind, quoteArg } from '@shared/cmdline'
import { captureLoginEnv, encodePowerShell, findOnPath, resolveShell, type Env } from './shell-env'

export interface TerminalResult {
  success: boolean
  error?: string
}

/** A terminal that rejects its arguments exits with an error within this time. */
const EARLY_EXIT_MS = 800

/** Tried in order on Linux when neither the setting nor $TERMINAL names one. */
const LINUX_TERMINALS = [
  'xdg-terminal-exec',
  'x-terminal-emulator',
  'gnome-terminal',
  'ptyxis',
  'kgx',
  'konsole',
  'xfce4-terminal',
  'mate-terminal',
  'tilix',
  'terminator',
  'ghostty',
  'kitty',
  'alacritty',
  'wezterm',
  'foot',
  'xterm'
]

/**
 * argv that runs `command` in `shell` and then leaves the user at its prompt.
 * Ctrl+C or a syntax error in the command must not close the window.
 */
export function posixSessionArgv(shell: string, command: string): string[] {
  const name = path.posix.basename(shell)
  const echo = `printf '%s\\n' ${quoteArg(`$ ${command}`, 'posix')}`
  if (name === 'bash') {
    // Run as the last startup step, so `cd`, `export` and `source` carry over
    // to the prompt that follows.
    const rc = `[ -f ~/.bashrc ] && . ~/.bashrc\n${echo}\n${command}\n`
    return [shell, '-c', 'exec "$0" --rcfile <(printf %s "$1") -i', shell, rc]
  }
  if (name === 'fish') return [shell, '-C', `${echo}\n${command}`]
  return ['/bin/sh', '-c', 'trap : INT; "$0" -ic "$1"; exec "$0" -i', shell, `${echo}\n${command}`]
}

/** Arguments that make terminal `name` open a new window in `cwd` running `argv`. */
export function linuxTerminalArgs(name: string, cwd: string, argv: string[]): string[] {
  switch (name) {
    case 'xdg-terminal-exec':
      return argv
    case 'gnome-terminal':
    case 'kgx':
      return [`--working-directory=${cwd}`, '--', ...argv]
    case 'ptyxis':
      return ['--new-window', '-d', cwd, '--', ...argv]
    case 'konsole':
      return ['--workdir', cwd, '-e', ...argv]
    case 'xfce4-terminal':
    case 'mate-terminal':
    case 'terminator':
      return [`--working-directory=${cwd}`, '-x', ...argv]
    case 'ghostty':
      return [`--working-directory=${cwd}`, '-e', ...argv]
    case 'kitty':
      return ['--directory', cwd, ...argv]
    case 'wezterm':
      return ['start', '--cwd', cwd, '--', ...argv]
    case 'foot':
      return ['-D', cwd, ...argv]
    default:
      // xterm's convention, which most others follow; cwd is inherited.
      return ['-e', ...argv]
  }
}

/** Quote one argument the way Windows programs parse their command line. */
function winQuote(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/**
 * `cmd.exe` arguments that open a new console window (`start`) with `command`.
 * Every special character is caret-escaped, quotes included, so the outer cmd
 * hands the text to `start` untouched.
 */
export function windowsTerminalArgs(shell: string, command: string): string[] {
  const kind = detectShellKind(shell, 'win32')
  const inner =
    kind === 'powershell'
      ? `${winQuote(shell)} -NoLogo -NoExit -EncodedCommand ${encodePowerShell(command)}`
      : kind === 'cmd'
        ? `${winQuote(shell)} /S /K "${command}"`
        : [shell, '-c', `${command}\nexec "$0" -i`, shell].map(winQuote).join(' ')
  return ['/d', '/s', '/c', `"start "" ${inner.replace(/[()%!^"<>&|]/g, '^$&')}"`]
}

/** Contents of the .command file macOS terminals open. It deletes itself. */
export function macCommandScript(dir: string, cwd: string, argv: string[]): string {
  const q = (s: string): string => quoteArg(s, 'posix')
  return `#!/bin/sh\nrm -rf ${q(dir)}\ncd ${q(cwd)} || exit 1\nclear\nexec ${argv.map(q).join(' ')}\n`
}

/** The terminal to start on Linux: its path, and the name that decides its flags. */
async function findLinuxTerminal(override: string, env: Env): Promise<{ file: string; name: string } | null> {
  const wanted = override ? [override] : [env.TERMINAL?.trim(), ...LINUX_TERMINALS]
  for (const t of wanted) {
    if (!t) continue
    const file = path.isAbsolute(t) ? t : await findOnPath(t, env)
    if (!file) continue
    try {
      // x-terminal-emulator is a link to the real one, on Debian sometimes
      // through "<name>.wrapper"; the real program takes the better flags.
      const real = await fs.realpath(file)
      const base = path.basename(real)
      if (!base.endsWith('.wrapper')) return { file, name: base.replace(/^gnome-terminal\.real$/, 'gnome-terminal') }
      const name = base.slice(0, -'.wrapper'.length)
      const direct = await findOnPath(name, env)
      return direct ? { file: direct, name } : { file, name: base }
    } catch {
      /* missing: try the next */
    }
  }
  return null
}

function launch(
  file: string,
  args: string[],
  opts: { cwd: string; env: Env; windowsVerbatimArguments?: boolean }
): Promise<TerminalResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env as NodeJS.ProcessEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: process.platform === 'win32',
      windowsVerbatimArguments: opts.windowsVerbatimArguments
    })
    const timer = setTimeout(() => resolve({ success: true }), EARLY_EXIT_MS)
    child.once('error', (err) => {
      clearTimeout(timer)
      resolve({ success: false, error: err.message })
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code ? { success: false, error: `${path.basename(file)} exited with code ${code}` } : { success: true })
    })
    child.unref()
  })
}

export async function runInTerminal(
  command: string,
  cwd: string,
  opts: { shell?: string; terminal?: string } = {}
): Promise<TerminalResult> {
  try {
    // A missing folder would otherwise be reported as a missing terminal.
    if (!(await fs.stat(cwd)).isDirectory()) return { success: false, error: `Not a folder: ${cwd}` }
    const shell = await resolveShell(opts.shell)
    const env = await captureLoginEnv()
    const terminal = opts.terminal?.trim() ?? ''

    if (process.platform === 'win32') {
      return await launch(env.ComSpec || 'cmd.exe', windowsTerminalArgs(shell, command), {
        cwd,
        env,
        windowsVerbatimArguments: true
      })
    }
    const argv = posixSessionArgv(shell, command)
    if (process.platform === 'darwin') {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-term-'))
      const script = path.join(dir, 'run.command')
      await fs.writeFile(script, macCommandScript(dir, cwd, argv), { mode: 0o700 })
      return await launch('/usr/bin/open', ['-a', terminal || 'Terminal', script], { cwd, env })
    }
    const found = await findLinuxTerminal(terminal, env)
    if (!found) {
      return {
        success: false,
        error: terminal
          ? `Terminal "${terminal}" was not found. Check Settings ▸ Behavior ▸ Terminal.`
          : 'No terminal program was found. Set one in Settings ▸ Behavior ▸ Terminal.'
      }
    }
    return await launch(found.file, linuxTerminalArgs(found.name, cwd, argv), { cwd, env })
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}
