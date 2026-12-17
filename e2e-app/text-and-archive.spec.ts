import { test, expect, type Page } from '@playwright/test'
import * as fs from 'fs'
import * as path from 'path'
import { start, cd, goTo, names, location, type Session } from './app'

/**
 * Viewer / editor text handling (wrap, copy, find, go to line), the zip
 * shortcuts on a Linux desktop, and how a selected row looks — checked in
 * the running app, by what the windows show and what lands on the clipboard.
 */

let s: Session

test.afterEach(async () => {
  await s?.close()
})

const LONG = 'The quick brown fox jumps over the lazy dog. '.repeat(30).trim()

function writeText(): string[] {
  const lines = ['first line', LONG, ...Array.from({ length: 300 }, (_, i) => `row ${i + 3}`), 'needle here', 'last line']
  fs.writeFileSync(path.join(s.dir, 'notes.txt'), lines.join('\n'))
  return lines
}

async function openWith(key: 'F3' | 'F4', name: string): Promise<Page> {
  await cd(s.page, s.dir)
  await goTo(s.page, name)
  const [win] = await Promise.all([s.app.waitForEvent('window'), s.page.keyboard.press(key)])
  await win.waitForLoadState('domcontentloaded')
  await win.waitForSelector(key === 'F3' ? '[data-text-view] [data-line]' : '[data-testid="editor-text"] .cm-content')
  return win
}

/** The editor's text as drawn (every line of a short file is on screen). */
const editorText = (e: Page): Promise<string> =>
  e.locator('[data-testid="editor-text"] .cm-line').evaluateAll((ls) => ls.map((l) => l.textContent ?? '').join('\n'))

const clipboard = (): Promise<string> => s.app.evaluate(({ clipboard }) => clipboard.readText())

test.describe('viewer', () => {
  test('long lines wrap to the window, W unwraps, and the choice is remembered', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    const view = v.locator('[data-text-view]')
    await expect(view).toHaveAttribute('data-wrap', 'on')
    // No sideways scrolling while wrapped; the long line takes several rows.
    const fits = await view.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    expect(fits).toBe(true)
    const rowsOfLine2 = await v.locator('[data-line="1"]').count()
    expect(rowsOfLine2).toBeGreaterThan(2)
    // Line numbers only on the first row of a wrapped line.
    const numbers = await v.locator('[data-text-view] span[aria-hidden="true"]').allInnerTexts()
    expect(numbers.slice(0, 3)).toEqual(['1', '2', ''])

    await v.keyboard.press('w')
    await expect(view).toHaveAttribute('data-wrap', 'off')
    expect(await v.locator('[data-line="1"]').count()).toBe(1)
    await expect(v.getByTestId('viewer-wrap')).toHaveAttribute('aria-pressed', 'false')
    await Promise.all([v.waitForEvent('close'), v.keyboard.press('Escape').catch(() => {})])

    const v2 = await openWith('F3', 'notes.txt')
    await expect(v2.locator('[data-text-view]')).toHaveAttribute('data-wrap', 'off')
    await v2.getByTestId('viewer-wrap').click()
    await expect(v2.locator('[data-text-view]')).toHaveAttribute('data-wrap', 'on')
  })

  test('mouse-selected text copies with Ctrl+C, also across wrapped rows', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    const first = v.locator('[data-line="0"]').first()
    const box = (await first.boundingBox())!
    // Drag from the start of "first line" to the middle of the long line's 2nd row.
    const row2 = v.locator('[data-line="1"]').nth(1)
    const box2 = (await row2.boundingBox())!
    await v.mouse.move(box.x + 1, box.y + box.height / 2)
    await v.mouse.down()
    await v.mouse.move(box2.x + 40, box2.y + box2.height / 2, { steps: 5 })
    await v.mouse.up()
    await v.keyboard.press('Control+c')
    const text = await clipboard()
    expect(text.startsWith('first line\nThe quick brown fox')).toBe(true)
    // Wrapped rows join without a line break: the copy is the file's own text.
    expect(LONG.startsWith(text.split('\n')[1])).toBe(true)
    await expect(v.getByTestId('viewer-flash')).toContainText('Copied 2 lines')
  })

  test('Ctrl+A then Ctrl+C copies the whole file, not just the rows on screen', async () => {
    s = await start()
    const lines = writeText()
    const v = await openWith('F3', 'notes.txt')
    await v.keyboard.press('Control+a')
    await v.keyboard.press('Control+c')
    const got = await clipboard()
    expect(got.length).toBe(lines.join('\n').length)
    expect(got).toBe(lines.join('\n'))
  })

  test('Ctrl+G goes to a line; search finds a match below the fold', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    await v.keyboard.press('Control+g')
    await v.keyboard.type('250')
    await v.keyboard.press('Enter')
    await expect(v.locator('[data-line="249"]').first()).toBeInViewport()
    await v.keyboard.press('Control+f')
    await v.keyboard.type('needle')
    await expect(v.locator('[data-line="302"]').first()).toBeInViewport()
    // Esc in the Go-to box closes the box, not the viewer.
    await v.keyboard.press('Control+g')
    await v.keyboard.press('Escape')
    await expect(v.getByTestId('goto-line')).toHaveCount(0)
    expect(v.isClosed()).toBe(false)
  })
})

test.describe('viewer, harder cases', () => {
  test('a drag that scrolls far keeps where it started', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    await v.getByTestId('viewer-wrap').click() // unwrapped: one row per line
    const from = v.locator('[data-line="3"]').first()
    const b = (await from.boundingBox())!
    await v.mouse.move(b.x + 1, b.y + b.height / 2)
    await v.mouse.down()
    await v.mouse.move(b.x + 30, b.y + b.height / 2 + 20, { steps: 3 })
    // Hold the drag below the bottom edge: the view scrolls by itself.
    const box = (await v.locator('[data-text-view]').boundingBox())!
    await v.mouse.move(b.x + 30, box.y + box.height + 15, { steps: 3 })
    await expect.poll(() => v.locator('[data-text-view]').evaluate((el) => el.scrollTop), { timeout: 8000 }).toBeGreaterThan(2500)
    await v.mouse.move(b.x + 31, box.y + box.height - 30)
    await v.mouse.up()
    await v.keyboard.press('Control+c')
    const text = await clipboard()
    expect(text.startsWith('row 4\nrow 5\n')).toBe(true)
    expect(text.split('\n').length).toBeGreaterThan(100)
  })

  test('Shift+click extends a selection; triple-click takes the whole wrapped line', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    await v.locator('[data-line="3"]').first().click({ position: { x: 2, y: 6 } })
    await v.locator('[data-line="10"]').first().click({ position: { x: 30, y: 6 }, modifiers: ['Shift'] })
    await v.keyboard.press('Control+c')
    expect(await clipboard()).toMatch(/^row 4\n[\s\S]*\nrow 1/)
    await v.locator('[data-line="1"]').nth(1).click({ clickCount: 3 })
    await v.keyboard.press('Control+c')
    expect(await clipboard()).toBe(LONG)
  })

  test('search marks each match and finds one deep inside a long line', async () => {
    s = await start()
    const long = Array.from({ length: 4000 }, (_, i) => `"item-${i}"`).join(',')
    fs.writeFileSync(path.join(s.dir, 'min.json'), `[${long}]`)
    const v = await openWith('F3', 'min.json')
    await v.keyboard.press('Control+f')
    await v.keyboard.type('item-3999"')
    await expect(v.getByTestId('viewer-match-count')).toHaveText('1 / 1')
    await expect(v.locator('mark').filter({ hasText: 'item-3999"' })).toBeInViewport()
    // Unwrapped, the view scrolls sideways to it.
    await v.locator('[data-text-view]').click()
    await v.keyboard.press('w')
    await v.keyboard.press('F3')
    await expect(v.locator('mark').filter({ hasText: 'item-3999"' })).toBeInViewport()
  })

  test('right-click on selected text reaches the app menu with that text', async () => {
    s = await start()
    writeText()
    const v = await openWith('F3', 'notes.txt')
    await v.locator('[data-line="0"]').first().dblclick({ position: { x: 8, y: 6 } })
    const p = s.app.evaluate(({ BrowserWindow }) => new Promise<string>((resolve) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('viewer'))!
      win.webContents.once('context-menu', (_e, params) => resolve(params.selectionText))
    }))
    await v.locator('[data-line="0"]').first().click({ button: 'right', position: { x: 8, y: 6 } })
    expect(await p).toBe('first')
  })
})

test.describe('editor', () => {
  test('Tab indents selected lines, Shift+Tab outdents, Ctrl+Z undoes', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'code.txt'), 'one\ntwo\nthree\n')
    const e = await openWith('F4', 'code.txt')
    await e.keyboard.press('Control+a')
    await e.keyboard.press('Tab')
    expect(await editorText(e)).toBe('\tone\n\ttwo\n\tthree\n')
    await e.keyboard.press('Shift+Tab')
    expect(await editorText(e)).toBe('one\ntwo\nthree\n')
    await e.keyboard.press('Control+z')
    expect(await editorText(e)).toBe('\tone\n\ttwo\n\tthree\n')
    await e.keyboard.press('Control+z')
    expect(await editorText(e)).toBe('one\ntwo\nthree\n')
    // No selection: a plain tab at the caret, and the next key lands after it.
    await e.keyboard.press('Control+Home')
    await e.keyboard.press('Tab')
    await e.keyboard.type('x')
    expect((await editorText(e)).startsWith('\txone')).toBe(true)
    await e.keyboard.press('Escape')
    await expect(e.getByTestId('editor-close-confirm')).toBeVisible()
    await Promise.all([e.waitForEvent('close'), e.getByRole('button', { name: /Don.t save/ }).click()])
  })


  test('wrap toggles with Alt+Z, Ctrl+G jumps, Ctrl+F finds, Ln/Col follows', async () => {
    s = await start()
    writeText()
    const e = await openWith('F4', 'notes.txt')
    const ta = e.getByTestId('editor-text')
    const scroller = ta.locator('.cm-scroller')
    await expect(ta).toHaveAttribute('data-wrap', 'on')
    expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await e.keyboard.press('Alt+z')
    await expect(ta).toHaveAttribute('data-wrap', 'off')
    expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

    await e.keyboard.press('Control+g')
    await e.keyboard.type('200')
    await e.keyboard.press('Enter')
    await expect(e.getByText(/Ln 200, Col 1/)).toBeVisible()
    // The editor scrolls on the next frame, after the status bar has updated.
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000)
    // Typing goes into the text at the new place.
    await e.keyboard.type('X')
    await expect(ta.locator('.cm-line', { hasText: /^Xrow 200$/ })).toBeVisible()

    await e.keyboard.press('Control+f')
    await e.keyboard.type('needle')
    await e.keyboard.press('Enter')
    expect(await e.evaluate(() => window.getSelection()?.toString())).toBe('needle')
    await expect(e.getByText(/Ln 303/)).toBeVisible()
    // Esc closes the find box, then (modified) asks about saving.
    await e.keyboard.press('Escape')
    await expect(e.getByTestId('editor-find')).toHaveCount(0)
    await e.keyboard.press('Escape')
    await expect(e.getByTestId('editor-close-confirm')).toBeVisible()
    await Promise.all([e.waitForEvent('close'), e.getByRole('button', { name: /Don.t save/ }).click()])
  })

  test('typing stays instant in an 80,000-line file', async () => {
    s = await start()
    const lines = Array.from({ length: 80_000 }, (_, i) => `line ${String(i + 1).padStart(6, '0')} the quick brown fox jumps over the lazy dog`)
    fs.writeFileSync(path.join(s.dir, 'big.txt'), lines.join('\n') + '\n')
    await cd(s.page, s.dir)
    // Both panels in the scratch folder before touching files.
    await s.page.keyboard.press('Alt+z')
    await expect.poll(() => location(s.page, 'right')).toBe(s.dir)
    const e = await openWith('F4', 'big.txt')
    await expect(e.getByText(/80,000 lines/)).toBeVisible()
    // In the middle of the file: the slow case for a plain text area.
    await e.keyboard.press('Control+g')
    await e.keyboard.type('40000')
    await e.keyboard.press('Enter')
    await expect(e.getByText(/Ln 40,?000, Col 1/)).toBeVisible()

    const t0 = Date.now()
    await e.keyboard.type('hello')
    await expect(e.locator('.cm-line', { hasText: /^helloline 040000 / })).toBeVisible()
    const ms = Date.now() - t0
    console.log(`typing 5 characters in an 80k-line file: ${ms} ms`)
    expect(ms).toBeLessThan(300)
    await expect(e.getByText(/Ln 40,?000, Col 6/)).toBeVisible()
    expect(await e.title()).toBe('big.txt *')

    await e.keyboard.press('Escape')
    await expect(e.getByTestId('editor-close-confirm')).toBeVisible()
    await Promise.all([e.waitForEvent('close'), e.getByRole('button', { name: /Don.t save/ }).click()])
  })
})

test.describe('zip and unzip from the keyboard', () => {
  test('a lone Alt leaves the keyboard on the list; Alt+P packs, Alt+U / Alt+F9 unpack', async () => {
    test.skip(process.platform !== 'linux', 'Linux desktop behaviour')
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'a.txt'), 'hello')
    await cd(s.page, s.dir)
    // Pack writes into the OTHER panel's folder: keep it inside the scratch dir.
    await s.page.keyboard.press('Alt+z')
    await expect.poll(() => location(s.page, 'right')).toBe(s.dir)
    await goTo(s.page, 'a.txt')
    await s.page.keyboard.press('Alt')
    const onMenu = await s.page.evaluate(() => !!document.activeElement?.closest('[role="menubar"]'))
    expect(onMenu).toBe(false)
    // The keys still drive the list after the Alt.
    await s.page.keyboard.press('Home')
    await goTo(s.page, 'a.txt')

    await s.page.keyboard.press('Alt+p')
    const dialog = s.page.locator('[aria-modal="true"]')
    await expect(dialog).toBeVisible()
    await s.page.keyboard.press('Enter')
    await expect.poll(() => names(s.page), { timeout: 5000 }).toContain('a.zip')
    expect(fs.existsSync(path.join(s.dir, 'a.zip'))).toBe(true)

    for (const chord of ['Alt+u', 'Alt+F9']) {
      await goTo(s.page, 'a.zip')
      await s.page.keyboard.press(chord)
      await expect(dialog).toBeVisible()
      await s.page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    // The File menu names the chords that work here.
    await s.page.getByRole('menuitem', { name: 'File' }).click()
    await expect(s.page.getByRole('menuitem', { name: /Pack to ZIP\s*Alt\+P/ })).toBeVisible()
  })
})

test.describe('selection look', () => {
  test('selected rows have no edge bar, with or without the cursor on them', async () => {
    s = await start()
    for (const n of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(s.dir, n), n)
    await cd(s.page, s.dir)
    await goTo(s.page, 'a.txt')
    await s.page.keyboard.press('Insert') // marks a, cursor moves to b
    await s.page.keyboard.press('Insert') // marks b, cursor on c
    await s.page.keyboard.press('ArrowUp') // cursor on selected b
    const shadows = await s.page.evaluate(() =>
      [...document.querySelectorAll('[data-selected="true"]')].map((r) => getComputedStyle(r).boxShadow)
    )
    expect(shadows).toHaveLength(2)
    for (const sh of shadows) expect(sh === 'none' || !/ 4px 0px 0px/.test(sh)).toBe(true)
  })
})
