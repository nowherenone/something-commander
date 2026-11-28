import { spawn, type ChildProcess } from 'child_process'

/** What the command line gets back for one command. */
export interface CommandResult {
  stdout: string
  stderr: string
  /** Exit code; 1 when the process could not be started or was killed. */
  code: number
  /** The user cancelled it (Esc / Ctrl+C in the command line). */
  cancelled?: boolean
  /** Killed by a signal that was not our own cancel (e.g. `kill` from outside). */
  signal?: string
  /** More output than `maxOutputBytes` was produced; the rest was dropped. */
  truncated?: boolean
  /** The shell itself could not be started (bad Settings ▸ Shell, missing folder). */
  spawnError?: string
}

export interface RunOptions {
  cwd: string
  shell?: string
  /** stdout + stderr kept; anything beyond is counted but not stored. Default 1 MiB. */
  maxOutputBytes?: number
  /** Lets the caller cancel the run later with `cancelCommand(runId)`. */
  runId?: string
}

const DEFAULT_MAX_OUTPUT = 1024 * 1024

interface Running {
  child: ChildProcess
  cancelled: boolean
}

const running = new Map<string, Running>()

function shellInvocation(command: string, shellOverride?: string): { file: string; args: string[] } {
  const shell = shellOverride || (process.platform === 'win32' ? 'powershell.exe' : '/bin/bash')
  const base = shell.replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.exe$/, '')
  if (base === 'cmd') return { file: shell, args: ['/d', '/s', '/c', command] }
  if (base === 'powershell' || base === 'pwsh') {
    return { file: shell, args: ['-NoLogo', '-NoProfile', '-Command', command] }
  }
  return { file: shell, args: ['-c', command] }
}

/** Kill the shell AND everything it started (`sleep 100 | cat` leaves no orphans). */
function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      child.kill()
    }
    return
  }
  try {
    // The child leads its own process group (detached), so -pid reaches the tree.
    process.kill(-pid, 'SIGTERM')
  } catch {
    try { child.kill('SIGTERM') } catch { /* already gone */ }
  }
  const force = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* already gone */ }
  }, 1500)
  force.unref?.()
  child.once('exit', () => clearTimeout(force))
}

/**
 * Run one command line through the shell.
 *  - No time limit: a long build runs until it ends or the user cancels it.
 *  - stdin is closed, so a program waiting for input (`cat`, `read`) sees
 *    end-of-file at once instead of hanging the command line.
 *  - Output is capped; the cap is reported, never mistaken for a failure.
 * Never rejects.
 */
export function runCommand(command: string, options: RunOptions): Promise<CommandResult> {
  const max = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT
  return new Promise<CommandResult>((resolve) => {
    const { file, args } = shellInvocation(command, options.shell)
    let child: ChildProcess
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      resolve({ stdout: '', stderr: '', code: 1, spawnError: message })
      return
    }

    const entry: Running = { child, cancelled: false }
    if (options.runId) running.set(options.runId, entry)

    const out: Buffer[] = []
    const err: Buffer[] = []
    let kept = 0
    let truncated = false
    const collect = (into: Buffer[]) => (chunk: Buffer): void => {
      const room = max - kept
      if (room <= 0) {
        truncated = true
        return
      }
      if (chunk.length > room) {
        truncated = true
        chunk = chunk.subarray(0, room)
      }
      kept += chunk.length
      into.push(chunk)
    }
    child.stdout?.on('data', collect(out))
    child.stderr?.on('data', collect(err))

    let settled = false
    const finish = (result: Partial<CommandResult> & { code: number }): void => {
      if (settled) return
      settled = true
      if (options.runId && running.get(options.runId) === entry) running.delete(options.runId)
      resolve({
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        ...(truncated ? { truncated: true } : {}),
        ...(entry.cancelled ? { cancelled: true } : {}),
        ...result
      })
    }

    child.on('error', (e) => finish({ code: 1, spawnError: e.message }))
    // 'close' (not 'exit'): all output has been read by then.
    child.on('close', (code, signal) => {
      if (signal && !entry.cancelled) finish({ code: code ?? 1, signal })
      else finish({ code: code ?? (entry.cancelled ? 130 : 1) })
    })
  })
}

/** Cancel a running command. Returns false when nothing runs under that id. */
export function cancelCommand(runId: string): boolean {
  const entry = running.get(runId)
  if (!entry) return false
  entry.cancelled = true
  killTree(entry.child)
  return true
}

/** Kill everything still running (app quit / window closed). */
export function cancelAllCommands(): void {
  for (const id of [...running.keys()]) cancelCommand(id)
}
