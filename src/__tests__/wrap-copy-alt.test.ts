import { describe, it, expect } from 'vitest'
import { buildRows, charCols, textBetween, wrapLine } from '../renderer/src/utils/text-wrap'
import { findAll, lineColAt, offsetOfLine } from '../renderer/src/utils/textarea-scroll'
import { chordFor, desktopTakesChord } from '../renderer/src/commands/catalog'
import { altTapOpensMenu } from '../renderer/src/components/layout/MenuBar'
import {
  DEFAULT_KEYBINDINGS,
  migrateDesktopSafeBindings,
  type Keybinding
} from '../renderer/src/stores/keybindings-store'

describe('soft wrap rows', () => {
  it('short lines stay one row; no wrapping when cols <= 0', () => {
    const r = buildRows(['abc', '', 'x'.repeat(500)], 0)
    expect(r.count).toBe(3)
    expect(Array.from(r.end)).toEqual([3, 0, 500])
  })

  it('a long line breaks after a space in the second half of the row', () => {
    const ends = wrapLine('aaaa bbbb cccc', 10)
    expect(ends).toEqual([10, 14])
    expect('aaaa bbbb cccc'.slice(0, 10)).toBe('aaaa bbbb ')
  })

  it('a long word breaks mid-word', () => {
    expect(wrapLine('x'.repeat(25), 10)).toEqual([10, 20, 25])
  })

  it('wide characters take two columns, tabs go to the next stop', () => {
    expect(charCols('漢'.codePointAt(0)!)).toBe(2)
    expect(wrapLine('漢'.repeat(6), 10)).toEqual([5, 6])
    expect(wrapLine('\tabcdefgh', 8)).toEqual([5, 9]) // tab = 4 cols
  })

  it('every character lands in exactly one row, in order', () => {
    const lines = ['word '.repeat(40), 'z'.repeat(33), '', 'a\tb\tc '.repeat(9)]
    const r = buildRows(lines, 17)
    for (let l = 0; l < lines.length; l++) {
      let joined = ''
      for (let i = r.firstRow[l]; i < r.firstRow[l + 1]; i++) {
        expect(r.line[i]).toBe(l)
        joined += lines[l].slice(r.start[i], r.end[i])
      }
      expect(joined).toBe(lines[l])
    }
  })

  it('copy text spans lines in either direction', () => {
    const lines = ['hello world', 'second', 'third line']
    expect(textBetween(lines, { line: 0, offset: 6 }, { line: 2, offset: 5 })).toBe('world\nsecond\nthird')
    expect(textBetween(lines, { line: 2, offset: 5 }, { line: 0, offset: 6 })).toBe('world\nsecond\nthird')
    expect(textBetween(lines, { line: 1, offset: 1 }, { line: 1, offset: 4 })).toBe('eco')
  })
})

describe('editor helpers', () => {
  it('line / column of an offset and the start of a line', () => {
    const t = 'ab\ncde\n\nf'
    expect(lineColAt(t, 0)).toEqual({ line: 1, col: 1 })
    expect(lineColAt(t, 5)).toEqual({ line: 2, col: 3 })
    expect(lineColAt(t, 8)).toEqual({ line: 4, col: 1 })
    expect(offsetOfLine(t, 2)).toBe(3)
    expect(offsetOfLine(t, 4)).toBe(8)
    expect(offsetOfLine(t, 99)).toBe(8)
  })

  it('find is case-insensitive and does not overlap', () => {
    expect(findAll('Aa aA aaa', 'aa')).toEqual([0, 3, 6])
    expect(findAll('abc', '')).toEqual([])
  })
})

describe('Alt on Linux desktops', () => {
  it('a lone Alt tap opens the menu bar only off Linux', () => {
    expect(altTapOpensMenu(true)).toBe(false)
    expect(altTapOpensMenu(false)).toBe(true)
  })

  it('pack / unpack / search have a chord the desktop does not take', () => {
    for (const action of ['pack', 'unpack', 'search']) {
      const shown = chordFor(action, DEFAULT_KEYBINDINGS, true)
      const b = DEFAULT_KEYBINDINGS.find((x) => x.action === action && chordFor(action, [x], true) === shown)!
      expect(desktopTakesChord(b, true), `${action} → ${shown}`).toBe(false)
    }
    expect(chordFor('pack', DEFAULT_KEYBINDINGS, true)).toBe('Alt+P')
    expect(chordFor('pack', DEFAULT_KEYBINDINGS, false)).toBe('Alt+F5')
    expect(chordFor('unpack', DEFAULT_KEYBINDINGS, true)).toBe('Alt+U')
    expect(chordFor('driveMenuLeft', DEFAULT_KEYBINDINGS, true)).toBe('Alt+1')
    expect(chordFor('cmdlineHistory', DEFAULT_KEYBINDINGS, true)).toBe('Alt+H')
  })

  it('saved bindings gain the new chords only where they are free', () => {
    const saved: Keybinding[] = [
      { key: 'F5', alt: true, action: 'pack' },
      { key: 'u', alt: true, action: 'refresh' }
    ]
    const out = migrateDesktopSafeBindings(saved)
    expect(out).toContainEqual({ key: 'p', alt: true, action: 'pack' })
    expect(out.filter((b) => b.key === 'u' && b.alt)).toEqual([{ key: 'u', alt: true, action: 'refresh' }])
  })
})

describe('shortcuts on another keyboard layout', () => {
  it('a Cyrillic letter on the P key counts as P; symbols and Latin keys are unchanged', async () => {
    const { chordKey } = await import('../renderer/src/stores/keybindings-store')
    expect(chordKey({ key: 'з', code: 'KeyP' })).toBe('p')
    expect(chordKey({ key: 'А', code: 'KeyF' })).toBe('f')
    expect(chordKey({ key: 'P', code: 'KeyP' })).toBe('p')
    expect(chordKey({ key: '\\', code: 'Backslash' })).toBe('\\')
    expect(chordKey({ key: 'F5', code: 'F5' })).toBe('F5')
  })
})
