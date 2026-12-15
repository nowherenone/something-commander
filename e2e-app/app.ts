import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export interface Session {
  app: ElectronApplication
  page: Page
  /** Scratch folder for this test's files. */
  dir: string
  /** Console/page errors seen so far. */
  errors: string[]
  close: () => Promise<void>
  /** Quit and relaunch with the same profile and files (persistence checks). */
  restart: () => Promise<Session>
}

/**
 * Stands in for the user's terminal, so no test opens a window on the desktop.
 * Called like xterm (`-e argv…`), it logs the folder and runs the command.
 */
function seedFakeTerminal(base: string): void {
  const profile = path.join(base, 'profile')
  const settings = path.join(profile, 'settings.json')
  if (fs.existsSync(settings)) return
  const terminal = path.join(base, 'fake-terminal')
  fs.writeFileSync(terminal, `#!/bin/sh\npwd >> '${base}/terminal.log'\nshift\nexec "$@" >> '${base}/terminal.log' 2>&1\n`, {
    mode: 0o755
  })
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(settings, JSON.stringify({ terminal, shell: '/bin/bash' }))
}

const ROOT = path.resolve(__dirname, '..')

/** Launch the built app off-screen with a throwaway profile. */
export async function start(
  opts: { bookmarks?: Array<{ name: string; path: string }>; base?: string } = {}
): Promise<Session> {
  const base = opts.base ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sc-app-'))
  const dir = path.join(base, 'files')
  fs.mkdirSync(dir, { recursive: true })
  seedFakeTerminal(base)
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const app = await _electron.launch({
      args: ['--no-sandbox', '--ozone-platform=headless', `--user-data-dir=${path.join(base, 'profile')}`, ROOT],
      env: { ...process.env, ELECTRON_RENDERER_URL: '' }
    })
    const page = await app.firstWindow()
    await page.waitForSelector('[role="row"]')
    return { app, page }
  }
  let { app, page } = await launch()
  if (opts.bookmarks) {
    await page.evaluate(
      (b) => window.api.store.set('bookmarks', b),
      opts.bookmarks.map((b, i) => ({ id: `b${i}`, pluginId: 'local-filesystem', ...b }))
    )
    await app.close()
    ;({ app, page } = await launch())
  }
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message}`))
  // Settings and layout rehydrate from disk shortly after first paint.
  await page.waitForTimeout(800)
  return {
    app,
    page,
    dir,
    errors,
    close: async () => {
      await app.close().catch(() => {})
      fs.rmSync(base, { recursive: true, force: true })
    },
    restart: async () => {
      await app.close()
      return start({ base })
    }
  }
}

export type Side = 'left' | 'right'
const index = (side: Side): number => (side === 'left' ? 0 : 1)

/**
 * Drag a row of the left panel onto a row (or, with null, the background) the
 * way the OS does: our native drag offers copy and link but never "move", and
 * Chromium drops nothing when the page asks for an effect that is not offered.
 */
export async function nativeDrag(s: Session, from: string, files: string[], to: string | null, side: Side = 'left'): Promise<void> {
  const { page, app } = s
  await app.evaluate(({ ipcMain }) => ipcMain.removeAllListeners('util:nativeDragStart'))
  const list = (p: Side): string => `[data-file-list="${p}"]`
  const src = (await page.locator(`${list('left')} [data-entry-name="${from}"]`).boundingBox())!
  const dst = (await page.locator(to === null ? list(side) : `${list(side)} [data-entry-name="${to}"]`).boundingBox())!
  const x = dst.x + 80
  const y = to === null ? dst.y + dst.height - 40 : dst.y + dst.height / 2
  await page.mouse.move(src.x + 80, src.y + src.height / 2)
  await page.mouse.down()
  await page.mouse.move(src.x + 95, src.y + src.height / 2 + 2, { steps: 4 })
  const cdp = await page.context().newCDPSession(page)
  const data = { items: [], files, dragOperationsMask: 1 | 2 }
  for (const type of ['dragEnter', 'dragOver', 'dragOver'] as const) {
    await cdp.send('Input.dispatchDragEvent', { type, x, y, data })
  }
  await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data })
  await cdp.detach()
  await page.mouse.up()
}

/** File names a panel shows, top to bottom ("..", then entries). */
export function names(page: Page, side: Side = 'left'): Promise<string[]> {
  return page.evaluate((i) => {
    const panel = document.querySelectorAll('[data-panel]')[i]
    return [...panel.querySelectorAll('[data-entry-name]')].map((r) => r.getAttribute('data-entry-name') || '')
  }, index(side))
}

/** Name under the cursor in a panel. */
export function cursor(page: Page, side: Side = 'left'): Promise<string | null> {
  return page.evaluate((i) => {
    const panel = document.querySelectorAll('[data-panel]')[i]
    return panel.querySelector('[data-cursor="true"]')?.getAttribute('data-entry-name') ?? null
  }, index(side))
}

/** Names marked as selected in a panel. */
export function selected(page: Page, side: Side = 'left'): Promise<string[]> {
  return page.evaluate((i) => {
    const panel = document.querySelectorAll('[data-panel]')[i]
    return [...panel.querySelectorAll('[data-selected="true"]')].map((r) => r.getAttribute('data-entry-name') || '')
  }, index(side))
}

/** The folder a panel shows, as written in its address bar. */
export function location(page: Page, side: Side = 'left'): Promise<string> {
  return page.evaluate((i) => {
    const panel = document.querySelectorAll('[data-panel]')[i]
    return panel.getAttribute('data-location') || ''
  }, index(side))
}

export function activePanel(page: Page): Promise<string | null> {
  return page.evaluate(() => document.querySelector('[data-panel][data-active="true"]')?.getAttribute('data-panel') ?? null)
}

/** Navigate the active panel by typing `cd` — the way a user would. */
export async function cd(page: Page, dir: string): Promise<void> {
  await page.keyboard.type(`cd "${dir}"`)
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    (d) => document.querySelector('[data-panel][data-active="true"]')?.getAttribute('data-location') === d,
    dir
  )
}

/** Put the cursor on a named row with the keyboard only. */
export async function goTo(page: Page, name: string, side: Side = 'left'): Promise<void> {
  const list = await names(page, side)
  const target = list.indexOf(name)
  if (target < 0) throw new Error(`"${name}" is not in the ${side} panel: ${list.join(', ')}`)
  await page.keyboard.press('Home')
  for (let i = 0; i < target; i++) await page.keyboard.press('ArrowDown')
}

export function tree(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, prefix: string): void => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name)
      const isDir = fs.statSync(full).isDirectory()
      out.push(prefix + name + (isDir ? '/' : ''))
      if (isDir) walk(full, `${prefix}${name}/`)
    }
  }
  walk(dir, '')
  return out
}
