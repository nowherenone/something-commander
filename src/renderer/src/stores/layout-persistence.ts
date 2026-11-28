import { useAppStore, type PanelId, type PanelViewMode } from './app-store'
import { usePanelStore, parentOffset, nearestExistingLocalDir } from './panel-store'
import { showToast } from '../components/layout/Toast'
import type { SortField } from '../utils/sort'

/**
 * Session layout persistence (UX plan F-11/F-12). One `layout` blob in the
 * store IPC covers everything the plan asks to survive a relaunch:
 *   - splitRatio and per-panel view modes,
 *   - every tab per panel with its plugin, directory, sort order, and cursor.
 * Window bounds live separately in the main process (`window-state.ts`).
 *
 * Landing (F-12): a panel with nothing restorable opens on $HOME instead of
 * the Filesystems roots page — roots stay reachable through the drive menu.
 */

const LAYOUT_KEY = 'layout'
/** Upper bound so a corrupted blob can't spawn unbounded tabs. */
const MAX_RESTORE_TABS = 8

interface SavedTab {
  pluginId: string
  locationId: string | null
  cursorIndex: number
  /**
   * Name of the row under the cursor. Restoring by name keeps the cursor on
   * the same file when the folder gained or lost files while the app was
   * closed; cursorIndex is the fallback (and covers older layouts).
   */
  cursorName?: string | null
  sortField: SortField
  sortDirection: 'asc' | 'desc'
}

interface SavedPanel {
  tabs: SavedTab[]
  activeTabIndex: number
}

export interface SavedLayout {
  splitRatio: number
  leftViewMode: PanelViewMode
  rightViewMode: PanelViewMode
  /** Which panel had the keyboard. Absent in layouts saved before this existed. */
  activePanel?: PanelId
  panels: Record<PanelId, SavedPanel>
}

/** Depth of in-flight restores — suppresses save subscriptions while > 0. */
let restoringDepth = 0

function isPanelViewMode(v: unknown): v is PanelViewMode {
  return v === 'brief' || v === 'tree' || v === 'info' || v === 'quickview'
}

function sanitizeLayout(raw: unknown): SavedLayout | null {
  if (!raw || typeof raw !== 'object') return null
  const l = raw as Partial<SavedLayout>
  if (!l.panels || typeof l.panels !== 'object') return null
  const sanitizePanel = (p: unknown): SavedPanel | null => {
    if (!p || typeof p !== 'object') return null
    const tabs = Array.isArray((p as SavedPanel).tabs)
      ? (p as SavedPanel).tabs.filter(
          (t): t is SavedTab =>
            !!t && typeof t === 'object' && typeof (t as SavedTab).pluginId === 'string'
        )
      : []
    if (tabs.length === 0) return null
    return { tabs: tabs.slice(0, MAX_RESTORE_TABS), activeTabIndex: Number((p as SavedPanel).activeTabIndex) || 0 }
  }
  const left = sanitizePanel(l.panels.left)
  const right = sanitizePanel(l.panels.right)
  if (!left || !right) return null
  return {
    splitRatio: typeof l.splitRatio === 'number' ? Math.min(0.85, Math.max(0.15, l.splitRatio)) : 0.5,
    leftViewMode: isPanelViewMode(l.leftViewMode) ? l.leftViewMode : 'brief',
    rightViewMode: isPanelViewMode(l.rightViewMode) ? l.rightViewMode : 'brief',
    activePanel: l.activePanel === 'right' ? 'right' : 'left',
    panels: { left, right }
  }
}

function captureLayout(): SavedLayout {
  const app = useAppStore.getState()
  const panel = usePanelStore.getState()
  const capturePanel = (id: PanelId): SavedPanel => {
    const slice = panel[id]
    return {
      tabs: slice.tabs.map((t) => ({
        pluginId: t.pluginId,
        locationId: t.locationId,
        cursorIndex: t.cursorIndex,
        cursorName: t.entries[t.cursorIndex - parentOffset(t)]?.name ?? null,
        sortField: t.sortConfig.field,
        sortDirection: t.sortConfig.direction
      })),
      activeTabIndex: Math.max(
        0,
        slice.tabs.findIndex((t) => t.id === slice.activeTabId)
      )
    }
  }
  return {
    splitRatio: app.splitRatio,
    leftViewMode: app.leftViewMode,
    rightViewMode: app.rightViewMode,
    activePanel: app.activePanel,
    panels: { left: capturePanel('left'), right: capturePanel('right') }
  }
}

/** Debounce for live saves. */
export const LAYOUT_SAVE_DELAY_MS = 600

let saveTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Write the layout NOW, cancelling a pending debounced save. Called when the
 * window is about to close: what is on screen at quit is what comes back.
 * Store writes are async IPC — the returned promise resolves once the main
 * process has written the file (the close handshake waits for it). Skipped
 * while a restore is still running: a half-restored layout must not
 * overwrite the saved one.
 */
export function flushLayout(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (restoringDepth > 0) return Promise.resolve()
  try {
    return Promise.resolve(window.api.store.set(LAYOUT_KEY, captureLayout())).catch(() => undefined)
  } catch {
    return Promise.resolve()
  }
}

/**
 * Live-save the layout on every panel/app change (debounced — dragging the
 * splitter or walking the cursor fires hundreds of updates), and flush it
 * when the window closes: on the main process's close handshake (it waits
 * for the write) and, best effort, on beforeunload.
 */
export function initLayoutPersistence(): () => void {
  const schedule = (): void => {
    if (restoringDepth > 0) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = null
      void window.api.store.set(LAYOUT_KEY, captureLayout())
    }, LAYOUT_SAVE_DELAY_MS)
  }
  const unsubPanel = usePanelStore.subscribe(schedule)
  const unsubApp = useAppStore.subscribe(schedule)
  const unsubFlush = window.api.app?.onFlushState?.(flushLayout)
  const onBeforeUnload = (): void => {
    // Only when a save is still pending: nothing to lose otherwise.
    if (saveTimer) void flushLayout()
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  return () => {
    unsubPanel()
    unsubApp()
    unsubFlush?.()
    window.removeEventListener('beforeunload', onBeforeUnload)
    // Tearing down must not drop a change still waiting for its save.
    if (saveTimer) void flushLayout()
  }
}

/** Navigate to $HOME (F-12); falls back to the roots page if IPC fails. */
export async function navigateHome(panelId: PanelId): Promise<void> {
  let home: string | null = null
  try {
    home = await window.api.util.getHomeDir()
  } catch {
    home = null
  }
  await usePanelStore.getState().navigateWithPlugin(panelId, 'local-filesystem', home)
}

/** Whether the panel's active tab is showing `locationId` on `pluginId`. */
function showsLocation(panelId: PanelId, tabId: string, pluginId: string, locationId: string | null): boolean {
  const tab = usePanelStore.getState().getActiveTab(panelId)
  return tab.id === tabId && tab.pluginId === pluginId && tab.locationId === locationId
}

/**
 * Open a saved tab's location in the panel's active tab. A folder that is gone
 * falls back to its nearest surviving parent, then $HOME, then the Filesystems
 * page — a tab never stays blank. Returns the path that could not be opened,
 * or null when the saved location itself loaded.
 */
async function openSavedLocation(panelId: PanelId, tabId: string, saved: SavedTab): Promise<string | null> {
  const store = (): ReturnType<typeof usePanelStore.getState> => usePanelStore.getState()
  const quiet = { silent: true } as const

  let alive = true
  if (saved.locationId !== null) {
    try {
      alive = await window.api.plugins.exists(saved.pluginId, saved.locationId)
    } catch {
      alive = false
    }
  }
  if (alive) {
    await store().navigateWithPlugin(panelId, saved.pluginId, saved.locationId, quiet)
    if (showsLocation(panelId, tabId, saved.pluginId, saved.locationId)) return null
  }

  // Dead location (deleted folder, unplugged drive, disconnected host).
  if (saved.pluginId === 'local-filesystem' && saved.locationId) {
    const parent = await nearestExistingLocalDir(saved.locationId)
    if (parent && parent !== saved.locationId) {
      await store().navigateWithPlugin(panelId, 'local-filesystem', parent, quiet)
      if (showsLocation(panelId, tabId, 'local-filesystem', parent)) return saved.locationId
    }
  }
  let home: string | null = null
  try {
    home = await window.api.util.getHomeDir()
  } catch {
    home = null
  }
  if (home) {
    await store().navigateWithPlugin(panelId, 'local-filesystem', home, quiet)
    if (showsLocation(panelId, tabId, 'local-filesystem', home)) return saved.locationId
  }
  await store().navigateWithPlugin(panelId, 'local-filesystem', null, quiet)
  return saved.locationId
}

/**
 * Restore one panel's tabs from the saved layout. Safe to run more than once:
 * the panel always ends with exactly the saved tabs (React StrictMode mounts
 * every panel twice in development, which used to add phantom tabs).
 */
async function restoreSavedPanel(panelId: PanelId, saved: SavedPanel): Promise<void> {
  // Start from a single tab, whatever an earlier run left behind.
  const before = usePanelStore.getState()[panelId]
  const keep = before.tabs[0]
  for (const t of before.tabs) {
    if (t.id !== keep.id) usePanelStore.getState().closeTab(panelId, t.id)
  }
  usePanelStore.getState().switchTab(panelId, keep.id)

  const tabIds: string[] = [keep.id]
  for (let i = 1; i < saved.tabs.length; i++) {
    usePanelStore.getState().addTab(panelId)
    tabIds.push(usePanelStore.getState().getActiveTab(panelId).id)
  }

  const missing: string[] = []
  for (let i = 0; i < tabIds.length; i++) {
    const t = saved.tabs[i]
    usePanelStore.getState().switchTab(panelId, tabIds[i])

    // Sort must be set before navigating — the listing builds with it.
    if (t.sortField === 'name' || t.sortField === 'extension' || t.sortField === 'size' || t.sortField === 'modifiedAt') {
      usePanelStore.getState().setSort(panelId, { field: t.sortField, direction: t.sortDirection })
    }

    const lost = await openSavedLocation(panelId, tabIds[i], t)
    if (lost !== null) {
      missing.push(lost)
      continue
    }

    // Restore the cursor onto the reloaded listing: on the same file by name,
    // else at the saved row (clamped to what loaded).
    const tab = usePanelStore.getState().getActiveTab(panelId)
    if (tab.id === tabIds[i]) {
      const byName = t.cursorName ? tab.entries.findIndex((e) => e.name === t.cursorName) : -1
      if (byName >= 0) {
        usePanelStore.getState().setCursor(panelId, byName + parentOffset(tab))
      } else {
        const maxIdx = tab.entries.length - 1 + parentOffset(tab)
        usePanelStore.getState().setCursor(panelId, Math.min(Math.max(0, Number(t.cursorIndex) || 0), Math.max(0, maxIdx)))
      }
    }
  }

  const finalTabs = usePanelStore.getState()[panelId].tabs
  if (finalTabs.length > 0) {
    const idx = Math.min(Math.max(0, saved.activeTabIndex), finalTabs.length - 1)
    usePanelStore.getState().switchTab(panelId, finalTabs[idx].id)
  }

  if (missing.length === 1) {
    showToast(`Folder no longer exists: ${missing[0]} — opened the nearest folder instead`)
  } else if (missing.length > 1) {
    showToast(`${missing.length} saved folders no longer exist — opened the nearest folders instead`)
  }
}

/** One restore per panel at a time: a second call joins the first. */
const restoresInFlight = new Map<PanelId, Promise<void>>()

/**
 * Restore one panel at boot: saved layout → legacy single-location blob →
 * HOME landing (F-12). Called from FilePanel's mount effect. Idempotent: a
 * second call while the first is still running (StrictMode's double mount)
 * shares its result instead of restoring again.
 */
export function restorePanelLocation(panelId: PanelId): Promise<void> {
  const running = restoresInFlight.get(panelId)
  if (running) return running
  const run = restorePanelLocationOnce(panelId).finally(() => {
    restoresInFlight.delete(panelId)
  })
  restoresInFlight.set(panelId, run)
  return run
}

async function restorePanelLocationOnce(panelId: PanelId): Promise<void> {
  restoringDepth++
  try {
    const [layoutRaw, legacyState, legacyLocation] = await Promise.all([
      window.api.store.get(LAYOUT_KEY),
      window.api.store.get(`panel-${panelId}-state`),
      window.api.store.get(`panel-${panelId}-location`)
    ])

    const layout = sanitizeLayout(layoutRaw)
    if (layout) {
      await restoreSavedPanel(panelId, layout.panels[panelId])
      return
    }

    // Legacy fallback: exactly the pre-F-11 behavior, but landing on HOME
    // instead of the roots page when nothing was ever saved (F-12).
    const state = legacyState as { pluginId?: string; locationId?: string } | null
    const pluginId = state?.pluginId || 'local-filesystem'
    const locationId = state?.locationId || (legacyLocation as string | null) || null
    if (locationId) {
      const tabId = usePanelStore.getState().getActiveTab(panelId).id
      const lost = await openSavedLocation(panelId, tabId, {
        pluginId,
        locationId,
        cursorIndex: 0,
        sortField: 'name',
        sortDirection: 'asc'
      })
      if (lost !== null) showToast(`Folder no longer exists: ${lost} — opened the nearest folder instead`)
    } else {
      await navigateHome(panelId)
    }
  } finally {
    restoringDepth--
  }
}

/**
 * Restore chrome (splitRatio + view modes) once at App boot. Returns true
 * when a saved layout was applied.
 */
export async function restoreLayoutChrome(): Promise<boolean> {
  const raw = await window.api.store.get(LAYOUT_KEY)
  const layout = sanitizeLayout(raw)
  if (!layout) return false
  const app = useAppStore.getState()
  app.setSplitRatio(layout.splitRatio)
  // Quick view is a momentary mode of the *other* panel; a relaunch starts
  // with both lists on screen.
  app.setViewMode('left', layout.leftViewMode === 'quickview' ? 'brief' : layout.leftViewMode)
  app.setViewMode('right', layout.rightViewMode === 'quickview' ? 'brief' : layout.rightViewMode)
  if (layout.activePanel) app.setActivePanel(layout.activePanel)
  return true
}
