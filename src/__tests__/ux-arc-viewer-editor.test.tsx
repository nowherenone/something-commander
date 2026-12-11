/**
 * UX walkthrough regressions, viewer (F3) and editor (F4):
 * Esc closes in one press, q closes the viewer, search steps through matches
 * with a counter, Text/Hex really switch, pictures open as pictures, the
 * status bar shows a clean path / "0 B" / honest line counts, the window title
 * is the file name; the editor saves with Ctrl+S wherever the focus is, never
 * loses unsaved text to a window close, and tells the panels what it saved.
 */
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { renderHook } from '@testing-library/react'
import { ViewerPage } from '../renderer/src/pages/ViewerPage'
import { EditorPage } from '../renderer/src/pages/EditorPage'
import { EditorView } from '@codemirror/view'
import { useEscapeKey } from '../renderer/src/hooks/useEscapeKey'
import {
  countLines,
  displayFilePath,
  findMatchingLines,
  imageMimeType,
  lineCountLabel,
  statusSize,
  stepMatch
} from '../renderer/src/pages/page-utils'

const util = (): Record<string, ReturnType<typeof vi.fn>> => window.api.util as never
const b64 = (s: string): string => btoa(s)
const key = (init: KeyboardEventInit): KeyboardEvent =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
const press = (init: KeyboardEventInit, target: EventTarget = document.activeElement || document.body): void => {
  act(() => void target.dispatchEvent(key(init)))
}

let closeSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  document.body.innerHTML = ''
  document.title = 'Something Commander'
  closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {})
  for (const name of ['readEntryContent', 'readFileChunk', 'saveEntryContent', 'notifyEntrySaved']) {
    util()[name].mockReset()
  }
  util().saveEntryContent.mockResolvedValue({ success: true, bytesWritten: 5 })
})
afterEach(() => closeSpy.mockRestore())

describe('page-utils', () => {
  it('shows paths without plugin prefixes or internal ids', () => {
    expect(displayFilePath('local-filesystem|/home/u/a.txt')).toBe('/home/u/a.txt')
    expect(displayFilePath('archive|/t/x.zip::dir/a.txt')).toBe('/t/x.zip › dir/a.txt')
    expect(displayFilePath('archive|archive:/t/x.zip::in.zip::sub/s.txt')).toBe('/t/x.zip › in.zip › sub/s.txt')
    expect(displayFilePath('sftp|user@host:22::/srv/a.txt')).toBe('user@host:22 › /srv/a.txt')
    expect(displayFilePath('/plain/path.txt')).toBe('/plain/path.txt')
  })
  it('sizes always carry a unit; line counts ignore the final newline', () => {
    const fmt = (n: number): string => `${n} B`
    expect(statusSize(0, fmt)).toBe('0 B')
    expect(statusSize(12, fmt)).toBe('12 B')
    expect(countLines([''])).toBe(0)
    expect(countLines(['hello', ''])).toBe(1)
    expect(countLines(['no trailing newline'])).toBe(1)
    expect(countLines(['a', 'b', ''])).toBe(2)
    expect(countLines(['a', '', 'b'])).toBe(3)
    expect(lineCountLabel(1)).toBe('1 line')
    expect(lineCountLabel(0)).toBe('0 lines')
    expect(lineCountLabel(1234, true)).toBe('~1,234 lines')
  })
  it('knows pictures by name', () => {
    expect(imageMimeType('img.PNG')).toBe('image/png')
    expect(imageMimeType('photo.jpeg')).toBe('image/jpeg')
    expect(imageMimeType('notes.txt')).toBeNull()
    expect(imageMimeType('Makefile')).toBeNull()
  })
  it('steps through matches in both directions and wraps', () => {
    const lines = ['x', 'needle', 'x', 'NEEDLE', 'x', 'a needle']
    const m = findMatchingLines(lines, 'needle')
    expect(m).toEqual([1, 3, 5])
    expect(findMatchingLines(lines, '')).toEqual([])
    expect(stepMatch(m, -1, 1, 2)).toBe(1) // first match at or after line 2
    expect(stepMatch(m, 0, 1)).toBe(1)
    expect(stepMatch(m, 2, 1)).toBe(0)
    expect(stepMatch(m, 0, -1)).toBe(2)
    expect(stepMatch([], 0, 1)).toBe(-1)
  })
})

describe('useEscapeKey', () => {
  it('runs the handler on the FIRST press even while a text field has focus', () => {
    const handler = vi.fn()
    renderHook(() => useEscapeKey(handler))
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    press({ key: 'Escape' })
    expect(handler).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(input) // no silent blur
  })
})

describe('<ViewerPage>', () => {
  const text = Array.from({ length: 300 }, (_, i) => `row ${i} ${[5, 150, 290].includes(i) ? 'needle' : 'hay'}`).join('\n') + '\n'
  const openText = async (content = text, path = 'local-filesystem|/t/text.txt', name = 'text.txt') => {
    util().readEntryContent.mockResolvedValue({ data: content, totalSize: content.length, isBinary: false })
    const view = render(<ViewerPage filePath={path} fileName={name} />)
    await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull())
    return view
  }
  const scroller = (): HTMLElement => document.querySelector('[class*="container"]') as HTMLElement
  const search = (): HTMLInputElement => document.querySelector('[data-search-input]') as HTMLInputElement
  const count = (): string | null => screen.queryByTestId('viewer-match-count')?.textContent ?? null

  it('titles the window with the file name and shows a clean one-line status', async () => {
    await openText('hello\n', 'archive|/t/plain.zip::a.txt', 'a.txt')
    expect(document.title).toBe('a.txt')
    const bar = document.querySelector('[class*="statusBar"]') as HTMLElement
    expect(bar.textContent).toContain('/t/plain.zip › a.txt')
    expect(bar.textContent).not.toMatch(/archive\||local-filesystem\||::/)
    expect(bar.textContent).toMatch(/\| 1 line(?!s)/)
  })

  it('an empty file is "0 B | 0 lines"', async () => {
    await openText('', 'local-filesystem|/t/zero.txt', 'zero.txt')
    expect((document.querySelector('[class*="statusBar"]') as HTMLElement).textContent).toMatch(/0 B \| 0 lines/)
  })

  it('search counts the matches and Enter / F3 / Shift+F3 move between them', async () => {
    await openText()
    press({ key: 'f', ctrlKey: true }, window)
    expect(document.activeElement).toBe(search())
    fireEvent.change(search(), { target: { value: 'needle' } })
    expect(count()).toBe('1 / 3')
    const first = scroller().scrollTop

    press({ key: 'Enter' }, search())
    await waitFor(() => expect(count()).toBe('2 / 3'))
    expect(scroller().scrollTop).toBeGreaterThan(first)
    expect(scroller().scrollTop).toBe(150 * 18 - 200)

    press({ key: 'F3' }, window)
    await waitFor(() => expect(count()).toBe('3 / 3'))
    press({ key: 'F3' }, window) // wraps
    await waitFor(() => expect(count()).toBe('1 / 3'))
    press({ key: 'F3', shiftKey: true }, window)
    await waitFor(() => expect(count()).toBe('3 / 3'))
    expect(scroller().scrollTop).toBe(290 * 18 - 200)

    fireEvent.change(search(), { target: { value: 'zzz' } })
    expect(count()).toBe('No matches')
  })

  it('Esc closes in one press even from the search box; q closes too (but types in the box)', async () => {
    await openText()
    search().focus()
    press({ key: 'q' }, search())
    expect(closeSpy).not.toHaveBeenCalled()
    press({ key: 'Escape' }, search())
    expect(closeSpy).toHaveBeenCalledTimes(1)
    search().blur()
    press({ key: 'q' }, document.body)
    expect(closeSpy).toHaveBeenCalledTimes(2)
  })

  it('Hex on a text file shows a hex dump, Text brings the text back', async () => {
    await openText('hello\n')
    fireEvent.click(screen.getByRole('button', { name: 'Hex' }))
    await screen.findByText(/00000000 68 65 6c 6c 6f 0a/)
    // Through the plugin system (archives / remote too), never a local-only read.
    expect(util().readEntryContent).toHaveBeenLastCalledWith('local-filesystem', '/t/text.txt', 0, 6)
    expect(util().readFileChunk).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Hex' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Text' }))
    expect(screen.getByText('hello')).toBeTruthy()
    expect(screen.queryByText(/00000000/)).toBeNull()
  })

  it('Text on a binary file shows its decoded text instead of staying on hex', async () => {
    util().readEntryContent.mockResolvedValue({ data: '00ff41420a43', totalSize: 6, isBinary: true })
    render(<ViewerPage filePath="local-filesystem|/t/bin.dat" fileName="bin.dat" />)
    await screen.findByText(/00000000 00 ff 41 42 0a 43/)
    fireEvent.click(screen.getByRole('button', { name: 'Text' }))
    await screen.findByText('C')
    expect(screen.queryByText(/00000000/)).toBeNull()
  })

  it('a picture opens as a picture, with Text / Hex still available', async () => {
    util().readEntryContent.mockResolvedValue({ data: '89504e47', totalSize: 4, isBinary: true })
    render(<ViewerPage filePath="local-filesystem|/t/img.png" fileName="img.png" />)
    const img = (await screen.findByRole('img')) as HTMLImageElement
    expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw==')
    expect(screen.getByRole('button', { name: 'Image' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Hex' }))
    await screen.findByText(/00000000 89 50 4e 47/)
  })
})

describe('<EditorPage>', () => {
  const open = async (content = 'hello\n', path = 'archive|/t/plain.zip::a.txt', name = 'a.txt') => {
    util().readEntryContent.mockResolvedValue({ data: content, totalSize: content.length, isBinary: false })
    render(<EditorPage filePath={path} fileName={name} />)
    const ta = await screen.findByRole('textbox', { name: 'File text' })
    act(() => ta.focus())
    return ta
  }
  /** Replace the whole text, as typing would. */
  const edit = (ta: HTMLElement, text: string): void => {
    const view = EditorView.findFromDOM(ta)!
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: 'input.type' }))
  }
  const confirm = (): HTMLElement | null => screen.queryByTestId('editor-close-confirm')

  it('Esc closes an unmodified file in ONE press with the text focused', async () => {
    const ta = await open()
    expect(document.title).toBe('a.txt')
    press({ key: 'Escape' }, ta)
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('modified: Esc asks; Esc again cancels AND gives the text its focus back', async () => {
    const ta = await open()
    edit(ta, 'EDIT hello\n')
    expect(document.title).toBe('a.txt *')
    press({ key: 'Escape' }, ta)
    expect(confirm()).not.toBeNull()
    expect(closeSpy).not.toHaveBeenCalled()
    expect(confirm()!.textContent).toMatch(/Save/)
    press({ key: 'Escape' })
    expect(confirm()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(ta))
  })

  it('Ctrl+S saves wherever the focus is and tells the panels what was saved', async () => {
    const ta = await open()
    edit(ta, 'EDIT hello\n')
    act(() => ta.blur())
    expect(document.activeElement).toBe(document.body)
    press({ key: 's', ctrlKey: true }, document.body)
    await waitFor(() => expect(util().saveEntryContent).toHaveBeenCalledWith('archive', '/t/plain.zip::a.txt', 'EDIT hello\n'))
    await waitFor(() => expect(util().notifyEntrySaved).toHaveBeenCalledWith('archive', '/t/plain.zip::a.txt'))
    await screen.findByText('Saved')
    expect(document.title).toBe('a.txt')
  })

  it('Ctrl+S in the question saves and closes', async () => {
    const ta = await open()
    edit(ta, 'x')
    press({ key: 'Escape' }, ta)
    press({ key: 's', ctrlKey: true })
    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1))
    expect(util().saveEntryContent).toHaveBeenCalledTimes(1)
  })

  it('"Don’t save" closes without saving', async () => {
    const ta = await open()
    edit(ta, 'y')
    press({ key: 'Escape' }, ta)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t save' }))
    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(util().saveEntryContent).not.toHaveBeenCalled()
  })

  it('a window close with unsaved text is refused and asks; a clean or confirmed close goes through', async () => {
    const ta = await open()
    const tryClose = (): BeforeUnloadEvent => {
      const e = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
      act(() => void window.dispatchEvent(e))
      return e
    }
    expect(tryClose().defaultPrevented).toBe(false) // nothing to lose

    edit(ta, 'unsaved')
    expect(tryClose().defaultPrevented).toBe(true)
    expect(confirm()).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Don’t save' }))
    expect(tryClose().defaultPrevented).toBe(false)
  })

  it('a CRLF file is saved with its CRLF line breaks; the status bar follows the caret', async () => {
    const ta = await open('a\r\nb😀c\r\n', 'local-filesystem|/t/w.txt', 'w.txt')
    const view = EditorView.findFromDOM(ta)!
    act(() => view.dispatch({ changes: { from: 0, insert: 'X' }, selection: { anchor: 6 }, userEvent: 'input.type' })) // after the emoji (a line break is one position)
    expect(document.body.textContent).toMatch(/Ln 2, Col 3/)
    expect(document.body.textContent).toMatch(/2 lines/)
    press({ key: 's', ctrlKey: true }, ta)
    await waitFor(() => expect(util().saveEntryContent).toHaveBeenCalledWith('local-filesystem', '/t/w.txt', 'Xa\r\nb😀c\r\n'))
  })

  it('a failed save keeps the window open and says why in plain words', async () => {
    util().saveEntryContent.mockResolvedValue({ success: false, error: "Error invoking remote method 'viewer:saveEntryContent': Error: EACCES: permission denied, open '/t/a.txt'" })
    const ta = await open('a', 'local-filesystem|/t/a.txt')
    edit(ta, 'b')
    press({ key: 'Escape' }, ta)
    fireEvent.click(within(confirm()!).getByRole('button', { name: /^Save/ }))
    await waitFor(() => expect(confirm()).toBeNull())
    expect(closeSpy).not.toHaveBeenCalled()
    const bar = document.body.textContent || ''
    expect(bar).not.toMatch(/Error invoking remote method/)
    expect(bar).toMatch(/ermission/)
  })
})
