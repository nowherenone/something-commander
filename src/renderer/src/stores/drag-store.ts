import { create } from 'zustand'
import type { Entry } from '@shared/types'
import type { PanelId } from './app-store'

/** A drag-and-drop transfer waiting to be started (or confirmed first). */
export interface DropRequest {
  type: 'copy' | 'move'
  sourceEntries: Entry[]
  sourcePluginId: string
  destinationDisplay: string
  destinationLocationId: string
  destinationPluginId: string
}

/**
 * Receives every drop before it runs. Return true when the drop was taken
 * over (e.g. a confirmation dialog was opened and will start it); return
 * false to let the list start it directly.
 */
export type DropHandler = (request: DropRequest) => boolean

interface DragState {
  isDragging: boolean
  dragSourcePanelId: PanelId | null
  draggedEntries: Entry[]
  dragSourcePluginId: string | null
  dragSourceLocationId: string | null
  dropTargetPanelId: PanelId | null
  /** `Date.now()` when the current drag started (0 when idle). */
  dragStartedAt: number
  /** An OS-level drag (from Finder/Explorer) is hovering the app (F-16). */
  externalDrag: boolean
  /** Folder row currently highlighted as the drop target (F-16). */
  rowDropTargetId: string | null
  /** Confirmation seam: the owner of the copy/move confirm dialog registers here. */
  dropHandler: DropHandler | null
  setDropHandler: (handler: DropHandler | null) => void

  startDrag: (
    panelId: PanelId,
    entries: Entry[],
    pluginId: string,
    locationId: string | null
  ) => void
  setDropTarget: (panelId: PanelId | null) => void
  setExternalDrag: (dragging: boolean) => void
  setRowDropTarget: (entryId: string | null) => void
  endDrag: () => void
}

export const useDragStore = create<DragState>((set) => ({
  isDragging: false,
  dragSourcePanelId: null,
  draggedEntries: [],
  dragSourcePluginId: null,
  dragSourceLocationId: null,
  dropTargetPanelId: null,
  dragStartedAt: 0,
  externalDrag: false,
  rowDropTargetId: null,
  dropHandler: null,
  setDropHandler: (handler) => set({ dropHandler: handler }),

  startDrag: (panelId, entries, pluginId, locationId) =>
    set({
      isDragging: true,
      dragSourcePanelId: panelId,
      draggedEntries: entries,
      dragSourcePluginId: pluginId,
      dragSourceLocationId: locationId,
      dropTargetPanelId: null,
      dragStartedAt: Date.now()
    }),

  setDropTarget: (panelId) => set({ dropTargetPanelId: panelId }),

  setExternalDrag: (dragging) =>
    set((s) =>
      s.externalDrag === dragging ? s : { externalDrag: dragging }
    ),

  setRowDropTarget: (entryId) =>
    set((s) => (s.rowDropTargetId === entryId ? s : { rowDropTargetId: entryId })),

  endDrag: () =>
    set({
      isDragging: false,
      dragSourcePanelId: null,
      draggedEntries: [],
      dragSourcePluginId: null,
      dragSourceLocationId: null,
      dropTargetPanelId: null,
      dragStartedAt: 0,
      externalDrag: false,
      rowDropTargetId: null
    })
}))
