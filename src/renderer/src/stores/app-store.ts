import { create } from 'zustand'

export type PanelId = 'left' | 'right'
export type PanelViewMode = 'brief' | 'tree' | 'info' | 'quickview'

interface AppState {
  activePanel: PanelId
  splitRatio: number
  driveMenuOpen: PanelId | null
  leftViewMode: PanelViewMode
  rightViewMode: PanelViewMode

  setActivePanel: (id: PanelId) => void
  toggleActivePanel: () => void
  setSplitRatio: (ratio: number) => void
  openDriveMenu: (panelId: PanelId) => void
  closeDriveMenu: () => void
  setViewMode: (panelId: PanelId, mode: PanelViewMode) => void
  /**
   * Ctrl+Q. Turns the panel OPPOSITE the active one into a viewer that follows
   * the active panel's cursor; pressing it again puts the file list back.
   */
  toggleQuickView: () => void
}

/** View mode of a panel. */
export function viewModeOf(
  state: Pick<AppState, 'leftViewMode' | 'rightViewMode'>,
  panelId: PanelId
): PanelViewMode {
  return panelId === 'left' ? state.leftViewMode : state.rightViewMode
}

/**
 * Whether the active panel is showing its file list. In tree / info / quick
 * view the list is not on screen, so nothing may move its cursor, change its
 * selection or start a file operation on it.
 */
export function activePanelShowsList(): boolean {
  const s = useAppStore.getState()
  return viewModeOf(s, s.activePanel) === 'brief'
}

export const useAppStore = create<AppState>((set) => ({
  activePanel: 'left',
  splitRatio: 0.5,
  driveMenuOpen: null,
  leftViewMode: 'brief',
  rightViewMode: 'brief',

  // The quick-view panel is a viewer for the other panel, never the active one.
  setActivePanel: (id) =>
    set((s) => (viewModeOf(s, id) === 'quickview' ? {} : { activePanel: id })),
  toggleActivePanel: () =>
    set((s) => {
      const next: PanelId = s.activePanel === 'left' ? 'right' : 'left'
      return viewModeOf(s, next) === 'quickview' ? {} : { activePanel: next }
    }),
  setSplitRatio: (ratio) => set({ splitRatio: Math.max(0.15, Math.min(0.85, ratio)) }),
  openDriveMenu: (panelId) => set({ driveMenuOpen: panelId }),
  closeDriveMenu: () => set({ driveMenuOpen: null }),
  setViewMode: (panelId, mode) => set(
    panelId === 'left' ? { leftViewMode: mode } : { rightViewMode: mode }
  ),
  toggleQuickView: () =>
    set((s) => {
      // Already on, on either side: Ctrl+Q switches it off again.
      if (s.leftViewMode === 'quickview' || s.rightViewMode === 'quickview') {
        return {
          leftViewMode: s.leftViewMode === 'quickview' ? 'brief' : s.leftViewMode,
          rightViewMode: s.rightViewMode === 'quickview' ? 'brief' : s.rightViewMode
        }
      }
      // The viewer follows the active panel's cursor, so that panel must be
      // showing its list.
      return s.activePanel === 'left'
        ? { leftViewMode: 'brief', rightViewMode: 'quickview' }
        : { rightViewMode: 'brief', leftViewMode: 'quickview' }
    })
}))
