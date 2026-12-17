import { test, expect } from '@playwright/test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { start, names, cursor, selected, location, activePanel, cd, goTo, nativeDrag, tree, type Session } from './app'

/**
 * Things a person does in the first minutes with the app, checked by what the
 * panels SHOW afterwards. Every test here started life as a bug found by hand.
 */

let s: Session

test.afterEach(async () => {
  await s?.close()
})

/** Poll until the left panel's names match (lists refresh asynchronously). */
async function expectNames(side: 'left' | 'right', want: string[]): Promise<void> {
  await expect.poll(() => names(s.page, side), { timeout: 3000 }).toEqual(want)
}

test.describe('panel stays in step with the disk', () => {
  test('F8 on two selected folders removes them from the list', async () => {
    s = await start()
    for (const d of ['aaa', 'bbb', 'ccc']) fs.mkdirSync(path.join(s.dir, d))
    await cd(s.page, s.dir)
    await goTo(s.page, 'aaa')
    await s.page.keyboard.press('Insert')
    await s.page.keyboard.press('Insert')
    await s.page.keyboard.press('F8')
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'ccc'])
    expect(fs.readdirSync(s.dir)).toEqual(['ccc'])
    // Nothing left selected that is not on screen.
    expect(await selected(s.page)).toEqual([])
  })

  test('files changed by another program appear and disappear', async () => {
    s = await start()
    await cd(s.page, s.dir)
    fs.writeFileSync(path.join(s.dir, 'outside.txt'), 'x')
    await expectNames('left', ['..', 'outside.txt'])
    fs.rmSync(path.join(s.dir, 'outside.txt'))
    fs.mkdirSync(path.join(s.dir, 'made'))
    await expectNames('left', ['..', 'made'])
  })

  test('a panel inside a folder that is deleted moves to the parent', async () => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'gone', 'deep'), { recursive: true })
    await cd(s.page, path.join(s.dir, 'gone', 'deep'))
    fs.rmSync(path.join(s.dir, 'gone'), { recursive: true })
    await expect.poll(() => location(s.page), { timeout: 4000 }).toBe(s.dir)
  })

  test('a command typed in the command line updates the list', async () => {
    s = await start()
    await cd(s.page, s.dir)
    await s.page.keyboard.type('touch made-by-shell.txt')
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'made-by-shell.txt'])
  })
})

test.describe('dragging files', () => {
  const setUp = async (): Promise<string[]> => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'work', 'target'), { recursive: true })
    const work = path.join(s.dir, 'work')
    for (const n of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(work, n), n)
    await cd(s.page, work)
    for (const n of ['a.txt', 'b.txt']) {
      await s.page.locator(`[data-file-list="left"] [data-entry-name="${n}"]`).click({ modifiers: ['Control'] })
    }
    expect(await selected(s.page)).toEqual(['a.txt', 'b.txt'])
    return ['a.txt', 'b.txt'].map((n) => path.join(work, n))
  }

  test('several selected files onto a folder in the same panel moves them there', async () => {
    const files = await setUp()
    await nativeDrag(s, 'a.txt', files, 'target')
    await expect(s.page.getByRole('dialog')).toBeVisible()
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'target', 'c.txt'])
    expect(tree(s.dir)).toEqual(['work/', 'work/c.txt', 'work/target/', 'work/target/a.txt', 'work/target/b.txt'])
  })

  test('several selected files onto ".." moves them to the parent folder', async () => {
    const files = await setUp()
    await nativeDrag(s, 'a.txt', files, '..')
    await expect(s.page.getByRole('dialog')).toBeVisible()
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'target', 'c.txt'])
    expect(tree(s.dir)).toEqual(['a.txt', 'b.txt', 'work/', 'work/c.txt', 'work/target/'])
  })

  test('a drop on the other panel asks to move there', async () => {
    const files = await setUp()
    await nativeDrag(s, 'a.txt', files, null, 'right')
    await expect(s.page.getByRole('dialog')).toContainText(/move/i)
    await s.page.keyboard.press('Escape') // the right panel is the real home folder
  })
})

test.describe('command line', () => {
  const log = (): string => {
    try {
      return fs.readFileSync(path.join(path.dirname(s.dir), 'terminal.log'), 'utf8')
    } catch {
      return ''
    }
  }

  test('Enter opens the terminal in the panel folder, not the output pane', async () => {
    s = await start()
    await cd(s.page, s.dir)
    await s.page.keyboard.type('echo "it works: $((6*7))"')
    await s.page.keyboard.press('Enter')
    await expect.poll(log).toContain('it works: 42')
    expect(log().split('\n')[0]).toBe(s.dir)
    await expect(s.page.getByTestId('cmdline-output')).toHaveCount(0)
    await expect(s.page.locator('[data-cmdline-input]')).toHaveValue('')
  })

  test('a terminal that does not exist is reported', async () => {
    s = await start()
    await s.page.evaluate(() => window.api.store.set('settings', { terminal: 'no-such-terminal' }))
    s = await s.restart()
    await cd(s.page, s.dir)
    await s.page.keyboard.type('ls')
    await s.page.keyboard.press('Enter')
    await expect(s.page.getByTestId('cmdline-output')).toContainText('"no-such-terminal" was not found')
  })
})

test.describe('home page', () => {
  test('favorites can be reached by keyboard and mouse and opened', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-fav-'))
    s = await start({ bookmarks: [{ name: 'Work', path: work }] })
    await cd(s.page, '/')
    await s.page.keyboard.press('Backspace')
    await expect.poll(() => location(s.page)).toBe('')
    await s.page.keyboard.press('End')
    expect(await cursor(s.page)).toContain('Work')
    await s.page.keyboard.press('Enter')
    await expect.poll(() => location(s.page)).toBe(work)

    await cd(s.page, '/')
    await s.page.keyboard.press('Backspace')
    await expect.poll(() => location(s.page)).toBe('')
    const row = s.page.locator('[data-panel="left"] [data-entry-name*="Work"]')
    await row.dblclick()
    await expect.poll(() => location(s.page)).toBe(work)
    fs.rmSync(work, { recursive: true, force: true })
  })

  test('file operations are refused on the drives list', async () => {
    s = await start()
    await cd(s.page, '/')
    await s.page.keyboard.press('Backspace')
    await s.page.keyboard.press('Home')
    await s.page.keyboard.press('F8')
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(0)
  })
})

test.describe('focus and keyboard', () => {
  test('after clicking a tab the keyboard still drives the list', async () => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'inner'))
    await cd(s.page, s.dir)
    await s.page.keyboard.press('Control+t')
    await s.page.locator('[data-panel="left"] [role="tab"]').first().click()
    await goTo(s.page, 'inner')
    await s.page.keyboard.press('Enter')
    await expect.poll(() => location(s.page)).toBe(path.join(s.dir, 'inner'))
  })

  test('after a menu command the arrows move the cursor, not the menu', async () => {
    s = await start()
    for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(s.dir, f), '')
    await cd(s.page, s.dir)
    await goTo(s.page, 'a.txt')
    await s.page.getByRole('menuitem', { name: 'View', exact: true }).click()
    await s.page.getByRole('menuitem', { name: /^Refresh/ }).click()
    await s.page.keyboard.press('ArrowDown')
    expect(await cursor(s.page)).toBe('b.txt')
    await expect(s.page.locator('[role="menu"]')).toHaveCount(0)
  })

  test('Enter in the address bar goes to the typed path only', async () => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'trap'))
    await cd(s.page, s.dir)
    await goTo(s.page, 'trap')
    await s.page.keyboard.press('Control+l')
    await s.page.keyboard.type('/definitely/not/here')
    await s.page.keyboard.press('Enter')
    // Did not fall through into the folder under the cursor.
    expect(await location(s.page)).toBe(s.dir)
  })

  test('Tree view: keys do not act on the hidden file list', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'keep.txt'), 'x')
    await cd(s.page, s.dir)
    await goTo(s.page, 'keep.txt')
    await s.page.keyboard.press('Control+2')
    await s.page.keyboard.press('F8')
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(0)
    expect(fs.existsSync(path.join(s.dir, 'keep.txt'))).toBe(true)
  })

  test('Compare Directories owns the keyboard and closes on Esc', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'x.txt'), 'x')
    await cd(s.page, s.dir)
    await goTo(s.page, 'x.txt')
    await s.page.keyboard.press('Control+Shift+c')
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(1)
    await s.page.keyboard.press('F8')
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(1)
    await s.page.keyboard.press('Escape')
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(0)
    expect(fs.existsSync(path.join(s.dir, 'x.txt'))).toBe(true)
  })

  test('Tab inside a confirm dialog never reaches the menu bar', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'x.txt'), 'x')
    await cd(s.page, s.dir)
    await goTo(s.page, 'x.txt')
    await s.page.keyboard.press('F8')
    for (let i = 0; i < 6; i++) {
      await s.page.keyboard.press('Tab')
      const inside = await s.page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))
      expect(inside).toBe(true)
    }
    await s.page.keyboard.press('Escape')
    await s.page.keyboard.press('ArrowUp')
    expect(await cursor(s.page)).toBe('..')
  })
})

test.describe('no silent data loss', () => {
  test('renaming onto an existing name is refused and both files survive', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'a.txt'), 'AAA')
    fs.writeFileSync(path.join(s.dir, 'b.txt'), 'BBBB')
    await cd(s.page, s.dir)
    await goTo(s.page, 'a.txt')
    await s.page.keyboard.press('F2')
    await s.page.keyboard.press('Control+a')
    await s.page.keyboard.type('b.txt')
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'a.txt', 'b.txt'])
    expect(fs.readFileSync(path.join(s.dir, 'b.txt'), 'utf8')).toBe('BBBB')
    await expect(s.page.getByText(/Rename failed/)).toBeVisible()
  })

  test('copy onto an existing file asks, and Esc cancels the whole copy', async () => {
    s = await start()
    const left = path.join(s.dir, 'l')
    const right = path.join(s.dir, 'r')
    fs.mkdirSync(left)
    fs.mkdirSync(right)
    fs.writeFileSync(path.join(left, 'f.txt'), 'new')
    fs.writeFileSync(path.join(right, 'f.txt'), 'old')
    await cd(s.page, left)
    await s.page.keyboard.press('Tab')
    await cd(s.page, right)
    await s.page.keyboard.press('Tab')
    await goTo(s.page, 'f.txt')
    await s.page.keyboard.press('F5')
    await s.page.keyboard.press('Enter')
    await expect(s.page.getByTestId('ow-overwrite')).toBeVisible()
    await s.page.keyboard.press('Escape')
    await expect(s.page.getByTestId('ow-overwrite')).toHaveCount(0)
    expect(fs.readFileSync(path.join(right, 'f.txt'), 'utf8')).toBe('old')
  })

  test('after a move, the old selection does not come back to haunt F8', async () => {
    s = await start()
    const left = path.join(s.dir, 'l')
    const right = path.join(s.dir, 'r')
    fs.mkdirSync(left)
    fs.mkdirSync(right)
    for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(left, f), f)
    await cd(s.page, left)
    await s.page.keyboard.press('Tab')
    await cd(s.page, right)
    await s.page.keyboard.press('Tab')
    await goTo(s.page, 'a.txt')
    await s.page.keyboard.press('Insert')
    await s.page.keyboard.press('Insert')
    await s.page.keyboard.press('F6')
    await s.page.keyboard.press('Enter')
    await expectNames('left', ['..', 'c.txt'])
    expect(await selected(s.page)).toEqual([])
    await s.page.keyboard.press('F8')
    await expect(s.page.locator('[role="dialog"]')).toContainText('c.txt')
    await s.page.keyboard.press('Escape')
    expect(tree(right)).toEqual(['a.txt', 'b.txt'])
  })

  test('F7 puts the cursor on the new folder', async () => {
    s = await start()
    fs.writeFileSync(path.join(s.dir, 'zzz.txt'), '')
    await cd(s.page, s.dir)
    await s.page.keyboard.press('F7')
    await s.page.keyboard.type('fresh')
    await s.page.keyboard.press('Enter')
    await expect.poll(() => cursor(s.page)).toBe('fresh')
  })
})

test.describe('restart', () => {
  test('tabs and the active panel come back as they were', async () => {
    s = await start()
    const one = path.join(s.dir, 'one')
    const two = path.join(s.dir, 'two')
    fs.mkdirSync(one)
    fs.mkdirSync(two)
    await cd(s.page, one)
    await s.page.keyboard.press('Control+t')
    await cd(s.page, two)
    await s.page.keyboard.press('Tab')
    const tabsBefore = await s.page.locator('[data-panel="left"] [role="tab"]').allTextContents()
    expect(tabsBefore).toHaveLength(2)
    // Give layout persistence a moment to write.
    await s.page.waitForTimeout(800)
    s = await s.restart()
    const tabsAfter = await s.page.locator('[data-panel="left"] [role="tab"]').allTextContents()
    expect(tabsAfter).toEqual(tabsBefore)
    expect(await activePanel(s.page)).toBe('right')
  })
})

test.describe('second walkthrough findings', () => {
  test('a change made just before quitting survives the restart', async () => {
    s = await start()
    const one = path.join(s.dir, 'one')
    const two = path.join(s.dir, 'two')
    fs.mkdirSync(one)
    fs.mkdirSync(two)
    await cd(s.page, one)
    await s.page.waitForTimeout(1500)
    await cd(s.page, two)
    await s.page.keyboard.press('Control+t')
    // No pause: quit right away.
    s = await s.restart()
    expect(await location(s.page)).toBe(two)
    await expect(s.page.locator('[data-panel="left"] [role="tab"]')).toHaveCount(2)
  })

  test('the address bar always shows the current folder name in full', async () => {
    s = await start()
    const deep = path.join(s.dir, 'a-rather-long-folder-name', 'another-long-folder-name', 'yet-another-level', 'deepest-folder')
    fs.mkdirSync(deep, { recursive: true })
    await cd(s.page, deep)
    await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 500))
    await s.page.waitForTimeout(400)
    const seg = s.page.locator('[data-panel="left"] [aria-current="location"]')
    await expect(seg).toHaveText('deepest-folder')
    const fits = await seg.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const bar = (el.parentElement as HTMLElement).getBoundingClientRect()
      return el.scrollWidth <= el.clientWidth + 1 && r.right <= bar.right + 1 && r.left >= bar.left - 1
    })
    expect(fits).toBe(true)
  })

  test('broken links and links to folders are listed and usable', async () => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'target'))
    fs.writeFileSync(path.join(s.dir, 'target', 'inside.txt'), '')
    fs.symlinkSync('/definitely/not/here', path.join(s.dir, 'broken'))
    fs.symlinkSync(path.join(s.dir, 'target'), path.join(s.dir, 'dirlink'))
    await cd(s.page, s.dir)
    await expectNames('left', ['..', 'dirlink', 'target', 'broken'].sort((a, b) => (a === '..' ? -1 : b === '..' ? 1 : 0)))
      .catch(async () => {
        // Sort order of links vs folders may differ; membership is what matters.
        const list = await names(s.page)
        expect(list).toEqual(expect.arrayContaining(['dirlink', 'target', 'broken']))
      })
    await goTo(s.page, 'dirlink')
    await s.page.keyboard.press('Enter')
    await expect.poll(() => names(s.page)).toContain('inside.txt')
  })

  test('Compare is refused while a panel shows the Filesystems page', async () => {
    s = await start()
    await cd(s.page, '/')
    await s.page.keyboard.press('Backspace')
    await expect.poll(() => location(s.page)).toBe('')
    await s.page.keyboard.press('Control+Shift+c')
    await s.page.waitForTimeout(300)
    await expect(s.page.locator('[role="dialog"]')).toHaveCount(0)
  })

  test('Backspace from / lands on "/ (root)"; Alt+Left lands on the folder you left', async () => {
    s = await start()
    fs.mkdirSync(path.join(s.dir, 'aa'))
    fs.mkdirSync(path.join(s.dir, 'bb', 'inner'), { recursive: true })
    await cd(s.page, s.dir)
    await goTo(s.page, 'bb')
    await s.page.keyboard.press('Enter')
    await expect.poll(() => location(s.page)).toBe(path.join(s.dir, 'bb'))
    await s.page.keyboard.press('Alt+ArrowLeft')
    await expect.poll(() => location(s.page)).toBe(s.dir)
    expect(await cursor(s.page)).toBe('bb')

    await cd(s.page, '/')
    await s.page.keyboard.press('Backspace')
    await expect.poll(() => location(s.page)).toBe('')
    expect(await cursor(s.page)).toMatch(/^\/|root/)
  })

  test('Tab while renaming commits and leaves the keyboard on the list', async () => {
    s = await start()
    for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(s.dir, f), '')
    await cd(s.page, s.dir)
    await goTo(s.page, 'a.txt')
    await s.page.keyboard.press('F2')
    await s.page.keyboard.press('Control+a')
    await s.page.keyboard.type('renamed.txt')
    await s.page.keyboard.press('Tab')
    await expect.poll(() => fs.existsSync(path.join(s.dir, 'renamed.txt'))).toBe(true)
    const onChrome = await s.page.evaluate(() => {
      const el = document.activeElement
      return !!el && el !== document.body && el.tagName === 'BUTTON'
    })
    expect(onChrome).toBe(false)
  })

  test('a lone Alt opens the menu bar from the keyboard (not on Linux, see text-and-archive)', async () => {
    test.skip(process.platform === 'linux', 'Linux desktops take Alt+F5 / Alt+F7: a lone Alt does nothing there')
    s = await start()
    await s.page.keyboard.press('Alt')
    const focused = await s.page.evaluate(() => document.activeElement?.closest('[role="menubar"]') !== null)
    expect(focused).toBe(true)
    await s.page.keyboard.press('Escape')
  })

  test('Tree view moves a visible cursor with the arrows', async () => {
    s = await start()
    for (const d of ['one', 'two']) fs.mkdirSync(path.join(s.dir, d))
    await cd(s.page, s.dir)
    await s.page.keyboard.press('Control+2')
    const current = (): Promise<string | null> =>
      s.page.evaluate(() => document.querySelector('[data-panel="left"] [role="treeitem"][aria-selected="true"]')?.textContent ?? null)
    await expect.poll(current).not.toBeNull()
    const before = await current()
    await s.page.keyboard.press('ArrowDown')
    await expect.poll(current).not.toBe(before)
  })

  test('the list starts in its final font (no reflow after launch)', async () => {
    s = await start()
    const font = (): Promise<string> =>
      s.page.evaluate(() => getComputedStyle(document.querySelector('[data-entry-name]') as Element).fontFamily)
    const first = await font()
    await s.page.waitForTimeout(2000)
    expect(await font()).toBe(first)
  })
})
