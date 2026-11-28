/**
 * UX walkthrough regressions, command line (main side): `cat` hung the line
 * for 30 s, nothing could be cancelled, long commands were killed and
 * reported as "exited with code 1", big output was reported as a failure.
 */
import { describe, it, expect } from 'vitest'
import * as os from 'os'
import * as fs from 'fs'
import * as path from 'path'
import { runCommand, cancelCommand } from '../main/ipc/command-runner'

const posix = process.platform !== 'win32'
const cwd = os.tmpdir()

describe.skipIf(!posix)('runCommand', () => {
  it('returns stdout, stderr and the real exit code', async () => {
    expect(await runCommand('echo out; echo err 1>&2; exit 3', { cwd })).toEqual({
      stdout: 'out\n',
      stderr: 'err\n',
      code: 3
    })
    expect((await runCommand('true', { cwd })).code).toBe(0)
  })

  it('runs in the given folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-arc-run-'))
    try {
      const r = await runCommand('pwd', { cwd: dir })
      expect(fs.realpathSync(r.stdout.trim())).toBe(fs.realpathSync(dir))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a program that reads stdin sees end-of-file at once (`cat` does not hang)', async () => {
    const started = Date.now()
    const r = await runCommand('cat; echo after', { cwd })
    expect(r).toMatchObject({ stdout: 'after\n', code: 0 })
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('cancel kills the whole process tree and says so — not "exit code 1"', async () => {
    const marker = path.join(os.tmpdir(), `ux-arc-marker-${process.pid}-${Date.now()}`)
    const started = Date.now()
    const pending = runCommand(`echo begun; (sleep 2; touch ${marker}) | cat; sleep 30`, {
      cwd,
      runId: 'r1'
    })
    await new Promise((r) => setTimeout(r, 300))
    expect(cancelCommand('r1')).toBe(true)
    const r = await pending
    expect(r.cancelled).toBe(true)
    expect(r.stdout).toBe('begun\n') // output produced before the cancel is kept
    expect(Date.now() - started).toBeLessThan(5000)
    await new Promise((r) => setTimeout(r, 2200))
    expect(fs.existsSync(marker)).toBe(false) // the grandchild died too
    expect(cancelCommand('r1')).toBe(false) // nothing left under that id
  })

  it('caps the output and flags it as truncated instead of failing', async () => {
    const r = await runCommand('seq 1 400000', { cwd, maxOutputBytes: 64 * 1024 })
    expect(r.code).toBe(0)
    expect(r.truncated).toBe(true)
    expect(r.cancelled).toBeUndefined()
    expect(Buffer.byteLength(r.stdout)).toBe(64 * 1024)
    expect(r.stdout.startsWith('1\n2\n3\n')).toBe(true)
  })

  it('reports a shell that cannot be started', async () => {
    const r = await runCommand('echo hi', { cwd, shell: '/nonexistent/shell-zzz' })
    expect(r.code).toBe(1)
    expect(r.spawnError).toMatch(/ENOENT/)
  })

  it('reports a kill from outside as a signal, not as a cancel', async () => {
    const r = await runCommand('kill -KILL $$', { cwd })
    expect(r.signal).toBe('SIGKILL')
    expect(r.cancelled).toBeUndefined()
  })
})
