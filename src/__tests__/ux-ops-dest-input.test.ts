/**
 * UX walkthrough, file-operations lane — what a typed copy/move destination
 * means. A relative path used to be resolved by the MAIN PROCESS against its
 * working directory ("Copied 1 file" — into a folder shown in neither panel),
 * and a bare file name was rejected with "Destination path is empty".
 */
import { describe, it, expect } from 'vitest'
import {
  classifyDestInput,
  invalidEntryNameReason,
  resolveDestInput,
  resolveRelativePath,
  type DestInputContext
} from '../renderer/src/utils/entry-helpers'

const ctx = (over: Partial<DestInputContext> = {}): DestInputContext => ({
  sourceDir: '/work/src',
  sourcePluginId: 'local-filesystem',
  targetDir: '/work/dst',
  targetPluginId: 'local-filesystem',
  homeDir: '/home/me',
  isSingleFile: true,
  ...over
})

describe('classifyDestInput', () => {
  it('tells the anchors apart', () => {
    expect(classifyDestInput('')).toBe('empty')
    expect(classifyDestInput('   ')).toBe('empty')
    expect(classifyDestInput('/abs/x')).toBe('absolute')
    expect(classifyDestInput('C:\\x\\y')).toBe('absolute')
    expect(classifyDestInput('\\\\server\\share')).toBe('absolute')
    expect(classifyDestInput('user@host:22::/dir/a.txt')).toBe('absolute')
    expect(classifyDestInput('~')).toBe('home')
    expect(classifyDestInput('~/Documents')).toBe('home')
    expect(classifyDestInput('notes.txt')).toBe('bare')
    expect(classifyDestInput('~notes.txt')).toBe('bare')
    expect(classifyDestInput('sub/rel.txt')).toBe('relative')
    expect(classifyDestInput('../up')).toBe('relative')
    expect(classifyDestInput('..')).toBe('relative')
  })
})

describe('resolveRelativePath', () => {
  it('collapses . and .. and never climbs above the root', () => {
    expect(resolveRelativePath('/a/b', 'c/d.txt')).toBe('/a/b/c/d.txt')
    expect(resolveRelativePath('/a/b', '../c/./d.txt')).toBe('/a/c/d.txt')
    expect(resolveRelativePath('/a', '../../../x')).toBe('/x')
    expect(resolveRelativePath('/', 'x')).toBe('/x')
    expect(resolveRelativePath('C:\\a\\b', '..\\c')).toBe('C:\\a\\c')
    expect(resolveRelativePath('C:\\', 'x\\y')).toBe('C:\\x\\y')
  })
})

describe('resolveDestInput (Total Commander rules)', () => {
  it('a bare file name is that name in the TARGET panel folder', () => {
    expect(resolveDestInput('justname.txt', ctx())).toEqual({
      ok: true,
      path: '/work/dst/justname.txt',
      pluginId: 'local-filesystem',
      endsWithSeparator: false
    })
  })

  it('a relative path starts at the SOURCE panel folder, on the source plugin', () => {
    expect(resolveDestInput('sub/rel.txt', ctx({ targetPluginId: 'sftp', targetDir: 'u@h:22::/r' }))).toEqual({
      ok: true,
      path: '/work/src/sub/rel.txt',
      pluginId: 'local-filesystem',
      endsWithSeparator: false
    })
    const up = resolveDestInput('../other/', ctx())
    expect(up).toMatchObject({ ok: true, path: '/work/other', endsWithSeparator: true })
  })

  it('for several items a bare name is a folder next to them', () => {
    expect(resolveDestInput('backup', ctx({ isSingleFile: false }))).toMatchObject({
      ok: true,
      path: '/work/src/backup'
    })
  })

  it('~ is the home folder', () => {
    expect(resolveDestInput('~/Documents/a.txt', ctx())).toMatchObject({
      ok: true,
      path: '/home/me/Documents/a.txt',
      pluginId: 'local-filesystem'
    })
    expect(resolveDestInput('~', ctx())).toMatchObject({ ok: true, path: '/home/me' })
    expect(resolveDestInput('~/x', ctx({ homeDir: undefined }))).toMatchObject({ ok: false })
  })

  it('a full path is used as typed; the trailing separator is remembered', () => {
    expect(resolveDestInput('/out/new/', ctx())).toEqual({
      ok: true,
      path: '/out/new',
      pluginId: 'local-filesystem',
      endsWithSeparator: true
    })
    expect(resolveDestInput('/', ctx())).toMatchObject({ ok: true, path: '/' })
    expect(resolveDestInput('conn::pre/fix/', ctx({ targetPluginId: 's3' }))).toMatchObject({
      ok: true,
      path: 'conn::pre/fix',
      pluginId: 's3'
    })
  })

  it('never produces a path relative to the process working directory', () => {
    for (const input of ['a.txt', 'sub/a.txt', './a.txt', '../a.txt', '~/a.txt', 'x\\y']) {
      const r = resolveDestInput(input, ctx())
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.path.startsWith('/')).toBe(true)
    }
  })

  it('empty input and an unusable base are errors, not guesses', () => {
    expect(resolveDestInput('  ', ctx())).toEqual({ ok: false, error: 'Destination path is empty' })
    expect(resolveDestInput('sub/x', ctx({ sourceDir: 'u@h:22::/r', sourcePluginId: 'sftp' }))).toMatchObject({
      ok: false
    })
  })
})

describe('invalidEntryNameReason', () => {
  it('rejects separators, dot names and blanks', () => {
    expect(invalidEntryNameReason('a/b')).toBeTruthy()
    // A backslash is a normal character on Linux/macOS, forbidden on Windows.
    const platform = Object.getOwnPropertyDescriptor(navigator, 'platform')
    Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true })
    expect(invalidEntryNameReason('a\\b')).toBeNull()
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true })
    expect(invalidEntryNameReason('a\\b')).toBeTruthy()
    if (platform) Object.defineProperty(navigator, 'platform', platform)
    else delete (navigator as unknown as Record<string, unknown>).platform
    expect(invalidEntryNameReason('..')).toBeTruthy()
    expect(invalidEntryNameReason(' ')).toBeTruthy()
    expect(invalidEntryNameReason('ok name.txt')).toBeNull()
  })
})
