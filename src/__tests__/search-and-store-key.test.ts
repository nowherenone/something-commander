import { describe, it, expect } from 'vitest'
import { contentPatternToRegExp, globToRegExp } from '../shared/glob'
import { isSafeStoreKey } from '../shared/store-key'

describe('globToRegExp (file search pattern)', () => {
  const matches = (pattern: string, name: string): boolean => globToRegExp(pattern).test(name)

  it('anchors wildcard patterns to the whole name', () => {
    expect(matches('*.txt', 'a.txt')).toBe(true)
    expect(matches('*.txt', 'a.txt.bak')).toBe(false)
    expect(matches('*.txt', 'atxt')).toBe(false) // "." is a literal dot
    expect(matches('report*', 'report-q3.pdf')).toBe(true)
    expect(matches('report*', 'q3-report.pdf')).toBe(false)
    expect(matches('a?c', 'abc')).toBe(true)
    expect(matches('a?c', 'abbc')).toBe(false)
  })

  it('treats regex metacharacters as literal text instead of throwing', () => {
    for (const p of ['c++', '(', '[', 'a{2', '\\', 'x|y', '$^', '*(1)*']) {
      expect(() => globToRegExp(p), p).not.toThrow()
    }
    expect(matches('c++', 'notes-c++.md')).toBe(true)
    expect(matches('c++', 'ccc.md')).toBe(false)
    expect(matches('*(1).txt', 'copy (1).txt')).toBe(true)
    expect(matches('*(1).txt', 'copy 1.txt')).toBe(false)
    expect(matches('x|y', 'x')).toBe(false)
    expect(matches('[draft]*', '[draft] plan.md')).toBe(true)
  })

  it('a pattern without wildcards matches anywhere in the name', () => {
    expect(matches('report', 'q3-report.pdf')).toBe(true)
    expect(matches('report', 'summary.pdf')).toBe(false)
  })

  it('is case-insensitive; `*` and `*.*` match everything', () => {
    expect(matches('*.TXT', 'a.txt')).toBe(true)
    for (const name of ['a.txt', 'Makefile', '.bashrc', '']) {
      expect(matches('*', name)).toBe(true)
      expect(matches('*.*', name)).toBe(true)
    }
    expect(matches('', 'anything')).toBe(true)
  })

  it('accepts several patterns separated by ; or ,', () => {
    expect(matches('*.txt; *.md', 'README.md')).toBe(true)
    expect(matches('*.txt,*.md', 'a.txt')).toBe(true)
    expect(matches('*.txt;*.md', 'a.pdf')).toBe(false)
  })
})

describe('contentPatternToRegExp', () => {
  it('uses a valid regex as a regex and anything else as literal text', () => {
    expect(contentPatternToRegExp('fo+').test('xx FOOO xx')).toBe(true)
    expect(() => contentPatternToRegExp('c++ (draft')).not.toThrow()
    expect(contentPatternToRegExp('c++ (draft').test('my C++ (draft) notes')).toBe(true)
    expect(contentPatternToRegExp('(').test('a ( b')).toBe(true)
  })
})

describe('isSafeStoreKey (store key → <userData>/<key>.json)', () => {
  it('accepts every key the app uses', () => {
    for (const key of [
      'settings',
      'bookmarks',
      'layout',
      'smb-connections',
      'panel-left-state',
      'panel-right-location',
      'window_state.v2'
    ]) {
      expect(isSafeStoreKey(key), key).toBe(true)
    }
  })

  it('rejects anything that could leave the directory or is not a plain name', () => {
    for (const key of [
      '../evil',
      '..',
      'a/../../b',
      'sub/key',
      'sub\\key',
      '/etc/passwd',
      'C:\\x',
      'a..b',
      '.hidden',
      '-flag',
      '',
      ' ',
      'a b',
      'nul\0byte',
      'x'.repeat(65),
      42,
      null,
      undefined,
      { toString: () => 'settings' }
    ]) {
      expect(isSafeStoreKey(key), String(key)).toBe(false)
    }
  })
})
