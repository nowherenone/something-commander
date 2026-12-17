import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { linuxTerminalArgs, macCommandScript, posixSessionArgv, runInTerminal, windowsTerminalArgs } from '../main/terminal'
import { allowedDropEffect } from '../renderer/src/utils/drop-classify'

const posix = describe.skipIf(process.platform === 'win32')

let dir: string
beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sc term'")))
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const wait = async (file: string): Promise<string> => {
  for (let i = 0; i < 50 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 50))
  return fs.readFileSync(file, 'utf8')
}

posix('posixSessionArgv', () => {
  /** Run the session with `typed` on stdin standing in for the user. */
  const session = (shell: string, command: string, typed: string): string => {
    const [file, ...args] = posixSessionArgv(shell, command)
    return execFileSync(file, args, {
      cwd: dir,
      input: typed,
      env: { ...process.env, HOME: dir },
      stdio: ['pipe', 'pipe', 'ignore']
    }).toString()
  }

  for (const shell of ['/bin/bash', '/bin/sh']) {
    it(`${shell}: runs the command, then stays at a prompt`, () => {
      const out = session(shell, `echo "it's $((6*7))"`, 'echo still-here\n')
      expect(out).toContain("it's 42")
      expect(out).toContain('still-here')
    })
    it(`${shell}: survives a syntax error in the command`, () => {
      expect(session(shell, 'echo "(', 'echo still-here\n')).toContain('still-here')
    })
  }

  it('bash: cd and variables carry over to the prompt', () => {
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
    expect(session('/bin/bash', 'cd sub; V=kept', 'echo "$V in $PWD"\n')).toContain(`kept in ${dir}/sub`)
  })

  it('bash: aliases from ~/.bashrc work in the command', () => {
    fs.writeFileSync(path.join(dir, '.bashrc'), "alias hey='echo from-alias'\n")
    expect(session('/bin/bash', 'hey', '')).toContain('from-alias')
  })
})

describe('terminal arguments', () => {
  it('each terminal gets its own flags; unknown ones get -e', () => {
    expect(linuxTerminalArgs('gnome-terminal', '/w d', ['sh', '-c', 'x'])).toEqual(['--working-directory=/w d', '--', 'sh', '-c', 'x'])
    expect(linuxTerminalArgs('konsole', '/w', ['sh'])).toEqual(['--workdir', '/w', '-e', 'sh'])
    expect(linuxTerminalArgs('whatever', '/w', ['sh'])).toEqual(['-e', 'sh'])
  })

  it('Windows: PowerShell stays open and gets the command encoded', () => {
    const line = windowsTerminalArgs('pwsh.exe', 'dir | more')[3]
    expect(line).toMatch(/^"start "" pwsh\.exe -NoLogo -NoExit -EncodedCommand [A-Za-z0-9+/=]+"$/)
  })

  it('Windows: cmd metacharacters are escaped for the outer cmd', () => {
    expect(windowsTerminalArgs('cmd.exe', 'echo "a&b" && dir %X%')[3]).toBe(
      '"start "" cmd.exe /S /K ^"echo ^"a^&b^" ^&^& dir ^%X^%^""'
    )
  })

  it('macOS: the script changes to the folder and quotes every argument', () => {
    const script = macCommandScript('/tmp/t', "/it's here", ['/bin/sh', '-c', 'a b'])
    expect(script).toContain("cd '/it'\\''s here' || exit 1")
    expect(script).toContain("exec /bin/sh -c 'a b'")
  })
})

describe.skipIf(process.platform !== 'linux')('runInTerminal', () => {
  const fake = (name: string, body: string): string => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return file
  }

  it('starts the configured terminal in the folder with the command', async () => {
    const terminal = fake('myterm', 'shift; exec "$@"')
    expect(await runInTerminal('pwd > where.txt', dir, { shell: '/bin/bash', terminal })).toEqual({ success: true })
    expect((await wait(path.join(dir, 'where.txt'))).trim()).toBe(dir)
  })

  it('reports a missing folder, a missing terminal and one that fails at once', async () => {
    expect((await runInTerminal('ls', '/definitely/not/here')).success).toBe(false)
    expect((await runInTerminal('ls', dir, { terminal: 'no-such-terminal' })).error).toContain('was not found')
    const terminal = fake('badterm', 'exit 3')
    expect((await runInTerminal('ls', dir, { terminal })).error).toContain('exited with code 3')
  })
})

describe('allowedDropEffect', () => {
  it('never asks for a move the drag source does not offer', () => {
    expect(allowedDropEffect('move', 'copyLink')).toBe('copy')
    expect(allowedDropEffect('move', 'copy')).toBe('copy')
    expect(allowedDropEffect('move', 'copyMove')).toBe('move')
    expect(allowedDropEffect('move', 'all')).toBe('move')
    expect(allowedDropEffect('copy', 'copyLink')).toBe('copy')
  })
})
