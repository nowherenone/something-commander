/**
 * UX day-2 walkthrough — quitting soon after a change lost it: the layout was
 * saved on a 600 ms debounce and a close dropped the pending save, so the
 * relaunch showed the previous folder, no new tab, the cursor on ".." and the
 * other panel active. Fix: a close handshake (main asks, renderer writes,
 * main closes) plus beforeunload / teardown flushes; the cursor is restored by
 * the NAME of its row.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  initLayoutPersistence,
  flushLayout,
  restorePanelLocation,
  LAYOUT_SAVE_DELAY_MS
} from '../renderer/src/stores/layout-persistence'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { dir, file, resetPanel, setTab, cursorName } from './helpers/ux-nav'

type Fn = ReturnType<typeof vi.fn>
const w = window as unknown as {
  api: {
    store: { get: Fn; set: Fn }
    plugins: { exists: Fn; readDirectory: Fn }
    app?: { onFlushState: Fn }
  }
}

let flushHandler: (() => Promise<void> | void) | null = null
let dispose: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left' })
  flushHandler = null
  w.api.app = {
    onFlushState: vi.fn((h: () => Promise<void> | void) => {
      flushHandler = h
      return () => {
        flushHandler = null
      }
    })
  }
})

afterEach(() => {
  dispose?.()
  dispose = null
  delete w.api.app
  vi.useRealTimers()
})

const savedLayouts = (): Array<{ activePanel: string; panels: { left: { tabs: Array<Record<string, unknown>> } } }> =>
  w.api.store.set.mock.calls.filter((c) => c[0] === 'layout').map((c) => c[1])

describe('pending layout is written when the window closes', () => {
  it('the close handshake writes the change made a moment ago', async () => {
    dispose = initLayoutPersistence()
    expect(w.api.app!.onFlushState).toHaveBeenCalledTimes(1)
    setTab('left', { locationId: '/w/new', entries: [file('/w/new/a'), file('/w/new/b')], cursorIndex: 2 })
    useAppStore.setState({ activePanel: 'right' })
    expect(savedLayouts()).toEqual([]) // still inside the debounce

    await flushHandler!()
    const saved = savedLayouts()
    expect(saved).toHaveLength(1)
    expect(saved[0].activePanel).toBe('right')
    expect(saved[0].panels.left.tabs[0]).toMatchObject({ locationId: '/w/new', cursorIndex: 2, cursorName: 'b' })

    // The debounced save no longer fires on top of it.
    vi.advanceTimersByTime(LAYOUT_SAVE_DELAY_MS * 2)
    expect(savedLayouts()).toHaveLength(1)
  })

  it('beforeunload and teardown flush a pending save instead of dropping it', () => {
    dispose = initLayoutPersistence()
    setTab('left', { locationId: '/w/x' })
    window.dispatchEvent(new Event('beforeunload'))
    expect(savedLayouts()).toHaveLength(1)

    setTab('left', { locationId: '/w/y' })
    dispose()
    dispose = null
    expect(savedLayouts().at(-1)!.panels.left.tabs[0]).toMatchObject({ locationId: '/w/y' })
  })

  it('flushLayout with nothing pending still writes the current state', async () => {
    await flushLayout()
    expect(savedLayouts()).toHaveLength(1)
  })
})

describe('the cursor comes back on the same row', () => {
  it('restores by name even when files were added meanwhile', async () => {
    vi.useRealTimers()
    w.api.plugins.exists.mockResolvedValue(true)
    w.api.plugins.readDirectory.mockResolvedValue({
      entries: [file('/w/0-new'), dir('/w/sub'), file('/w/a'), file('/w/b')],
      location: '/w',
      parentId: '/',
      extraColumns: []
    })
    w.api.store.get.mockImplementation(async (key: string) =>
      key === 'layout'
        ? {
            splitRatio: 0.5,
            leftViewMode: 'brief',
            rightViewMode: 'brief',
            activePanel: 'right',
            panels: {
              left: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w', cursorIndex: 2, cursorName: 'b', sortField: 'name', sortDirection: 'asc' }] },
              right: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w', cursorIndex: 0, sortField: 'name', sortDirection: 'asc' }] }
            }
          }
        : null
    )
    await restorePanelLocation('left')
    expect(usePanelStore.getState().getActiveTab('left').locationId).toBe('/w')
    expect(cursorName('left')).toBe('b')
  })
})

describe('the close handshake is wired end to end', () => {
  const read = (p: string): string => readFileSync(resolve(__dirname, '..', p), 'utf8')
  it('main holds the first close, asks the renderer, and resumes a quit', () => {
    const main = read('main/index.ts')
    expect(main).toMatch(/'app:flush-state'/)
    expect(main).toMatch(/'app:state-flushed'/)
    expect(main).toMatch(/event\.preventDefault\(\)/)
    expect(main).toMatch(/before-quit/)
    expect(main).toMatch(/app\.quit\(\)/)
    expect(main).toMatch(/setTimeout\(finish, FLUSH_TIMEOUT_MS\)/)
  })
  it('preload answers on the same channels', () => {
    const preload = read('preload/index.ts')
    expect(preload).toMatch(/APP_FLUSH_STATE = 'app:flush-state'/)
    expect(preload).toMatch(/APP_STATE_FLUSHED = 'app:state-flushed'/)
    expect(preload).toMatch(/\.finally\(\(\) => ipcRenderer\.send\(APP_STATE_FLUSHED\)\)/)
  })
})
