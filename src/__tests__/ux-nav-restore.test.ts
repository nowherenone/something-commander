/**
 * Session restore (UX report #7 and the "missing folder on restart" reports):
 * restoring twice must not multiply tabs, a folder that is gone falls back to
 * the nearest one that exists, no tab is ever left blank, and the active panel
 * comes back.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  restorePanelLocation,
  restoreLayoutChrome,
  initLayoutPersistence
} from '../renderer/src/stores/layout-persistence'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { resetPanel } from './helpers/ux-nav'

const api = window.api as unknown as {
  store: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> }
  util: { getHomeDir: ReturnType<typeof vi.fn> }
  plugins: { exists: ReturnType<typeof vi.fn>; readDirectory: ReturnType<typeof vi.fn> }
}

const tab = (locationId: string | null, extra: Record<string, unknown> = {}) => ({
  pluginId: 'local-filesystem',
  locationId,
  cursorIndex: 0,
  sortField: 'name',
  sortDirection: 'asc',
  ...extra
})

function saveLayout(left: ReturnType<typeof tab>[], extra: Record<string, unknown> = {}): void {
  api.store.get.mockImplementation(async (key: string) =>
    key === 'layout'
      ? {
          splitRatio: 0.5,
          leftViewMode: 'brief',
          rightViewMode: 'brief',
          panels: {
            left: { activeTabIndex: left.length - 1, tabs: left },
            right: { activeTabIndex: 0, tabs: [tab('/')] }
          },
          ...extra
        }
      : null
  )
}

const shown = (): Array<string | null> => usePanelStore.getState().left.tabs.map((t) => t.locationId)

beforeEach(() => {
  vi.clearAllMocks()
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  api.util.getHomeDir.mockResolvedValue('/home/test')
  api.plugins.exists.mockResolvedValue(true)
  api.plugins.readDirectory.mockImplementation(async (_p: string, loc: string | null) => ({
    entries: [],
    location: loc ?? 'Filesystems',
    parentId: loc && loc !== '/' ? '/' : null,
    extraColumns: []
  }))
})

describe('restoring the saved tabs', () => {
  it('twice at once (React StrictMode) still yields exactly the saved tabs', async () => {
    saveLayout([tab('/w/fx'), tab('/w/fx/long')])
    await Promise.all([restorePanelLocation('left'), restorePanelLocation('left')])
    expect(shown()).toEqual(['/w/fx', '/w/fx/long'])
    expect(usePanelStore.getState().getActiveTab('left').locationId).toBe('/w/fx/long')
  })

  it('again later (a remount) does not add tabs either', async () => {
    saveLayout([tab('/w/fx'), tab('/w/fx/long')])
    await restorePanelLocation('left')
    await restorePanelLocation('left')
    expect(shown()).toEqual(['/w/fx', '/w/fx/long'])
  })

  it('a folder that is gone opens its nearest existing parent', async () => {
    saveLayout([tab('/w/fx/deleted/deeper')])
    api.plugins.exists.mockImplementation(async (_p: string, loc: string) => !loc.startsWith('/w/fx/deleted'))
    await restorePanelLocation('left')
    expect(shown()).toEqual(['/w/fx'])
  })

  it('two tabs whose folders are gone both survive, each on a real folder', async () => {
    saveLayout([tab('/w/gone-a/x'), tab('/w/gone-b')])
    api.plugins.exists.mockImplementation(async (_p: string, loc: string) => loc === '/w' || loc === '/')
    await restorePanelLocation('left')
    expect(shown()).toEqual(['/w', '/w'])
    // Never the blank initial tab: every tab shows a listing with a name.
    for (const t of usePanelStore.getState().left.tabs) expect(t.locationDisplay).not.toBe('')
  })

  it('when nothing of the path is left, the tab lands on the home folder', async () => {
    saveLayout([tab('/vanished/dir')])
    api.plugins.exists.mockResolvedValue(false)
    await restorePanelLocation('left')
    expect(shown()).toEqual(['/home/test'])
  })

  it('when even the home folder cannot be read, the tab shows the Filesystems page with its drives', async () => {
    saveLayout([tab('/vanished/dir')])
    api.plugins.exists.mockResolvedValue(false)
    api.plugins.readDirectory.mockImplementation(async (_p: string, loc: string | null) => {
      if (loc !== null) throw new Error("ENOENT: no such file or directory, scandir '" + loc + "'")
      return {
        entries: [{ id: '/', name: '/ (root)', isContainer: true, size: -1, modifiedAt: 0, mimeType: '', iconHint: 'drive', meta: {}, attributes: { readonly: false, hidden: false, symlink: false } }],
        location: 'Filesystems',
        parentId: null,
        extraColumns: []
      }
    })
    await restorePanelLocation('left')
    const t = usePanelStore.getState().getActiveTab('left')
    expect(t.locationId).toBeNull()
    expect(t.entries.map((e) => e.name)).toEqual(['/ (root)'])
  })
})

describe('the active panel', () => {
  it('is saved with the layout', () => {
    vi.useFakeTimers()
    try {
      const stop = initLayoutPersistence()
      useAppStore.getState().setActivePanel('right')
      vi.advanceTimersByTime(700)
      stop()
    } finally {
      vi.useRealTimers()
    }
    const saved = api.store.set.mock.calls.filter((c) => c[0] === 'layout').pop()
    expect(saved?.[1]).toMatchObject({ activePanel: 'right' })
  })

  it('is restored at boot', async () => {
    saveLayout([tab('/w')], { activePanel: 'right' })
    await restoreLayoutChrome()
    expect(useAppStore.getState().activePanel).toBe('right')
  })

  it('a saved quick view does not come back as a dead panel', async () => {
    saveLayout([tab('/w')], { leftViewMode: 'quickview', activePanel: 'left' })
    await restoreLayoutChrome()
    expect(useAppStore.getState()).toMatchObject({ leftViewMode: 'brief', activePanel: 'left' })
  })
})
