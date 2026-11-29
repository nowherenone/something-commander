/**
 * Batch-2 panel behaviour: history, quick filter, swap, tab cycling, the
 * Ctrl+Left/Right "open in other panel" pair, and the command catalog that
 * feeds the palette and the keybinding editor.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { usePanelStore, pushHistory, parentOffset } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { panelCommands, openInPanel, localRootOf } from '../renderer/src/commands/panel-commands'
import {
  COMMANDS,
  commandLabel,
  formatChord,
  fuzzyScore,
  isRemappable
} from '../renderer/src/commands/catalog'
import { DEFAULT_KEYBINDINGS, migrateBindings } from '../renderer/src/stores/keybindings-store'
import type { Entry } from '../shared/types/entry'

const entry = (id: string, isContainer = false): Entry => ({
  id,
  name: id.split('/').pop() || id,
  isContainer,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: isContainer ? 'folder' : 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

/** readDirectory mock: every folder has the same three children under it. */
function mockFs(): void {
  vi.mocked(window.api.plugins.readDirectory).mockImplementation(async (_plugin, locationId) => ({
    entries: [
      entry(`${locationId}/docs`, true),
      entry(`${locationId}/Report.txt`),
      entry(`${locationId}/notes.md`)
    ],
    location: String(locationId),
    parentId: null,
    extraColumns: []
  }))
}

const tabOf = (id: 'left' | 'right') => usePanelStore.getState().getActiveTab(id)

describe('pushHistory', () => {
  it('appends, drops the forward tail, and ignores a repeat of the current spot', () => {
    let h = pushHistory({ history: [], historyIndex: -1 }, { pluginId: 'p', locationId: '/a' })
    h = pushHistory(h, { pluginId: 'p', locationId: '/b' })
    h = pushHistory(h, { pluginId: 'p', locationId: '/b' })
    expect(h.history.map((x) => x.locationId)).toEqual(['/a', '/b'])
    const branched = pushHistory({ ...h, historyIndex: 0 }, { pluginId: 'p', locationId: '/c' })
    expect(branched.history.map((x) => x.locationId)).toEqual(['/a', '/c'])
    expect(branched.historyIndex).toBe(1)
  })
})

describe('panel history, filter, swap', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockFs()
    useAppStore.setState({ activePanel: 'left' })
    for (const id of ['left', 'right'] as const) {
      const s = usePanelStore.getState()
      const t = s.getActiveTab(id)
      usePanelStore.setState({
        [id]: {
          tabs: [{ ...t, history: [], historyIndex: -1, filter: '', unfilteredEntries: null }],
          activeTabId: t.id
        }
      })
    }
    await usePanelStore.getState().navigate('left', '/a')
    await usePanelStore.getState().navigate('right', '/r')
  })

  it('Alt+Left / Alt+Right walk the visited folders without growing history', async () => {
    await usePanelStore.getState().navigate('left', '/a/docs')
    await usePanelStore.getState().navigate('left', '/a/docs/docs')
    await usePanelStore.getState().goBack('left')
    expect(tabOf('left').locationId).toBe('/a/docs')
    await usePanelStore.getState().goBack('left')
    expect(tabOf('left').locationId).toBe('/a')
    await usePanelStore.getState().goBack('left') // nothing further back
    expect(tabOf('left').locationId).toBe('/a')
    await usePanelStore.getState().goForward('left')
    expect(tabOf('left').locationId).toBe('/a/docs')
    expect(tabOf('left').history).toHaveLength(3)
  })

  it('a folder that vanished does not move the history pointer', async () => {
    await usePanelStore.getState().navigate('left', '/a/docs')
    vi.mocked(window.api.plugins.readDirectory).mockRejectedValueOnce(new Error('ENOENT'))
    await usePanelStore.getState().goBack('left')
    expect(tabOf('left').locationId).toBe('/a/docs')
    expect(tabOf('left').historyIndex).toBe(1)
  })

  it('quick filter narrows entries case-insensitively and restores them', () => {
    const s = usePanelStore.getState()
    s.setFilter('left', 'REP')
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['Report.txt'])
    // cursor lands on the first match, not on ".."
    expect(tabOf('left').cursorIndex).toBe(parentOffset(tabOf('left')))
    s.setFilter('left', '')
    expect(tabOf('left').entries).toHaveLength(3)
    expect(tabOf('left').unfilteredEntries).toBeNull()
  })

  it('the filter survives a reread and is dropped on navigation', async () => {
    usePanelStore.getState().setFilter('left', 'notes')
    await usePanelStore.getState().refresh('left')
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['notes.md'])
    expect(tabOf('left').unfilteredEntries).toHaveLength(3)
    await usePanelStore.getState().navigate('left', '/a/docs')
    expect(tabOf('left').filter).toBe('')
    expect(tabOf('left').entries).toHaveLength(3)
  })

  it('sorting while filtered keeps the hidden entries sorted too', () => {
    const s = usePanelStore.getState()
    s.setFilter('left', 'o') // docs, Report.txt, notes.md
    s.setSort('left', { field: 'name', direction: 'desc' })
    s.setFilter('left', '')
    const files = tabOf('left')
      .entries.filter((e) => !e.isContainer)
      .map((e) => e.name)
    expect(files).toEqual(['Report.txt', 'notes.md'])
  })

  it('Ctrl+U swaps what the panels show', () => {
    panelCommands.swapPanels()
    expect(tabOf('left').locationId).toBe('/r')
    expect(tabOf('right').locationId).toBe('/a')
  })

  it('Ctrl+Right from the left panel opens the folder under the cursor on the right', async () => {
    usePanelStore.getState().setCursor('left', parentOffset(tabOf('left'))) // "docs"
    openInPanel('right')
    await vi.waitFor(() => expect(tabOf('right').locationId).toBe('/a/docs'))
    // on a file, the current folder is used
    usePanelStore.getState().setCursor('left', parentOffset(tabOf('left')) + 1)
    openInPanel('right')
    await vi.waitFor(() => expect(tabOf('right').locationId).toBe('/a'))
  })

  it('Ctrl+Left in the left panel pulls the right panel folder over', async () => {
    openInPanel('left')
    await vi.waitFor(() => expect(tabOf('left').locationId).toBe('/r'))
  })

  it('target = source and tab cycling', async () => {
    panelCommands.matchPanels()
    await vi.waitFor(() => expect(tabOf('right').locationId).toBe('/a'))
    usePanelStore.getState().addTab('left')
    const ids = usePanelStore.getState().left.tabs.map((t) => t.id)
    expect(usePanelStore.getState().left.activeTabId).toBe(ids[1])
    panelCommands.nextTab()
    expect(usePanelStore.getState().left.activeTabId).toBe(ids[0])
    panelCommands.prevTab()
    expect(usePanelStore.getState().left.activeTabId).toBe(ids[1])
  })

  it('sort commands toggle direction on a repeat (size starts largest-first, like TC)', () => {
    panelCommands.sortBySize()
    expect(tabOf('left').sortConfig).toEqual({ field: 'size', direction: 'desc' })
    panelCommands.sortBySize()
    expect(tabOf('left').sortConfig).toEqual({ field: 'size', direction: 'asc' })
  })
})

describe('localRootOf', () => {
  it('finds posix and drive roots', () => {
    expect(localRootOf('/home/u/x')).toBe('/')
    expect(localRootOf('D:\\work\\x')).toBe('D:\\')
    expect(localRootOf('conn::/x')).toBeNull()
  })
})

describe('command catalog', () => {
  it('names every bound action', () => {
    const unnamed = DEFAULT_KEYBINDINGS.filter((b) => commandLabel(b.action) === b.action)
    expect(unnamed.map((b) => b.action)).toEqual([])
  })

  it('has no duplicate ids', () => {
    const ids = COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('formats chords and marks navigation primitives as fixed', () => {
    expect(formatChord({ key: 'c', ctrl: true, shift: true })).toBe('Ctrl+Shift+C')
    expect(formatChord({ key: 'ArrowLeft', alt: true })).toBe('Alt+←')
    expect(formatChord({ key: ' ' })).toBe('Space')
    expect(isRemappable('copy')).toBe(true)
    expect(isRemappable('switchPanel')).toBe(false)
  })

  it('fuzzy score prefers word starts and rejects non-matches', () => {
    expect(fuzzyScore('cpn', 'Copy names to clipboard')).toBeGreaterThan(
      fuzzyScore('cpn', 'Compare folders panel now')
    )
    expect(fuzzyScore('xyz', 'Copy')).toBe(-1)
    expect(fuzzyScore('', 'anything')).toBe(0)
  })
})

describe('migrateBindings', () => {
  it('adds commands a saved list has never heard of, without stealing a reused chord', () => {
    const saved = [
      { key: 'F5', action: 'copy' },
      { key: 'Enter', ctrl: true, action: 'rename' }, // replaced: Ctrl+Enter feeds the command line now
      { key: 's', ctrl: true, action: 'copy' } // user gave Ctrl+S to copy
    ]
    const out = migrateBindings(saved)
    expect(out.filter((b) => b.key === 'Enter' && b.ctrl && !b.shift).map((b) => b.action)).toEqual(['cmdlinePasteName'])
    expect(out.some((b) => b.action === 'historyBack')).toBe(true)
    expect(out.filter((b) => b.key === 's' && b.ctrl).map((b) => b.action)).toEqual(['copy'])
  })
})
