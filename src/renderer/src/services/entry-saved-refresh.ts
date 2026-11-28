import { usePanelStore } from '../stores/panel-store'
import { parseArchivePath } from '../utils/archive-path'

type PanelId = 'left' | 'right'
const PANELS: PanelId[] = ['left', 'right']

/**
 * Panels that must reread after `entryId` (on `pluginId`) was saved from the
 * editor window. Local folders are covered by the folder watcher; an archive
 * panel is not — nothing watches inside `x.zip` — so every panel showing that
 * archive (or one nested in it) is reread.
 */
export function panelsShowingSavedEntry(pluginId: string, entryId: string): PanelId[] {
  if (pluginId !== 'archive') return []
  const { archive } = parseArchivePath(entryId)
  if (!archive) return []
  const store = usePanelStore.getState()
  return PANELS.filter((panelId) => {
    const tab = store.getActiveTab(panelId)
    if (tab.pluginId !== 'archive' || !tab.locationId) return false
    const shown = parseArchivePath(tab.locationId).archive
    return shown === archive || shown.includes(archive) || archive.includes(shown)
  })
}

let installed = false

/** Reread archive panels when the editor saves into their archive. Idempotent. */
export function installEntrySavedRefresh(): void {
  if (installed || typeof window === 'undefined') return
  const subscribe = window.api?.util?.onEntrySaved
  if (typeof subscribe !== 'function') return
  installed = true
  subscribe((pluginId, entryId) => {
    for (const panelId of panelsShowingSavedEntry(pluginId, entryId)) {
      const tab = usePanelStore.getState().getActiveTab(panelId)
      if (tab.renamingEntryId || tab.isLoading) continue
      void usePanelStore.getState().refresh(panelId).catch(() => {})
    }
  })
}

installEntrySavedRefresh()
