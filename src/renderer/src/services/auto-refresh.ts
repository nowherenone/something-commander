import { usePanelStore } from '../stores/panel-store'
import { useOperationsStore } from '../stores/operations-store'

type PanelId = 'left' | 'right'
const PANELS: PanelId[] = ['left', 'right']
const LOCAL = 'local-filesystem'

/** Shortest gap between two automatic rereads of one panel. */
const IDLE_GAP_MS = 250
/** While files are being copied into a folder it changes constantly: reread less often. */
const BUSY_GAP_MS = 1000

/** The local folder a panel shows, or null (home page, archive, network). */
function watchedDir(panelId: PanelId): string | null {
  const tab = usePanelStore.getState().getActiveTab(panelId)
  return tab.pluginId === LOCAL && tab.locationId !== null ? tab.locationId : null
}

function operationRunning(): boolean {
  return useOperationsStore
    .getState()
    .operations.some((o) => o.status === 'running' || o.status === 'enumerating')
}

/**
 * Keeps both panels in step with the disk without anyone pressing Ctrl+R:
 * the folders on screen are watched, and coming back to the window rereads
 * them. Returns a function that undoes the installation.
 */
export function installAutoRefresh(): () => void {
  const timers: Partial<Record<PanelId, ReturnType<typeof setTimeout>>> = {}
  const lastRun: Record<PanelId, number> = { left: 0, right: 0 }

  const run = (panelId: PanelId): void => {
    delete timers[panelId]
    const store = usePanelStore.getState()
    const tab = store.getActiveTab(panelId)
    // Never pull the rug from under an inline rename or a listing in flight.
    if (tab.renamingEntryId || tab.isLoading) return
    lastRun[panelId] = Date.now()
    void store.refresh(panelId)
  }

  const schedule = (panelId: PanelId): void => {
    if (timers[panelId]) return
    const gap = operationRunning() ? BUSY_GAP_MS : IDLE_GAP_MS
    const wait = Math.max(0, lastRun[panelId] + gap - Date.now())
    timers[panelId] = setTimeout(() => run(panelId), wait)
  }

  let watched = ''
  const syncWatched = (): void => {
    const dirs = [...new Set(PANELS.map(watchedDir).filter((d): d is string => d !== null))]
    const key = dirs.join('\n')
    if (key === watched) return
    watched = key
    window.api.util.watchDirectories?.(dirs)
  }

  syncWatched()
  const unsubscribeStore = usePanelStore.subscribe(syncWatched)

  const unsubscribeDirs = window.api.util.onDirectoryChanged?.((dir) => {
    for (const panelId of PANELS) {
      if (watchedDir(panelId) === dir) schedule(panelId)
    }
  })

  // Switching back to the window: whatever happened meanwhile shows at once.
  const onFocus = (): void => {
    for (const panelId of PANELS) {
      if (usePanelStore.getState().getActiveTab(panelId).pluginId === LOCAL) schedule(panelId)
    }
  }
  window.addEventListener('focus', onFocus)

  return () => {
    unsubscribeStore()
    unsubscribeDirs?.()
    window.removeEventListener('focus', onFocus)
    for (const panelId of PANELS) {
      const timer = timers[panelId]
      if (timer) clearTimeout(timer)
    }
    window.api.util.watchDirectories?.([])
  }
}
