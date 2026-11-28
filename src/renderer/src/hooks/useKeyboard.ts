import { useEffect } from 'react'
import { useAppStore } from '../stores/app-store'
import { usePanelStore, parentOffset, hasParentEntry } from '../stores/panel-store'
import { useKeybindingsStore } from '../stores/keybindings-store'
import { useOverlayStore } from '../stores/overlay-store'
import { useSettingsStore } from '../stores/settings-store'
import { dispatchCommand } from '../commands/registry'
import { insertIntoCommandLine, typeIntoCommandLine } from '../stores/command-line-store'
import { openQuickFilter } from '../commands/panel-commands'

/**
 * Rows jumped by PageUp/PageDown (F-25): one screen of the active file list,
 * minus a context row — not a fixed 20 that ignores the viewport.
 */
function pageStep(): number {
  const activePanel = useAppStore.getState().activePanel
  const list = document.querySelector(`[data-file-list="${activePanel}"]`)
  const rowHeight = useSettingsStore.getState().rowHeight || 24
  const visible = list ? Math.floor(list.clientHeight / rowHeight) : 0
  return visible > 1 ? visible - 1 : 20
}

/** A modal dialog (or any overlay except the command output) is open. */
export function isModalOpen(): boolean {
  return (
    !!document.querySelector('[aria-modal="true"]') ||
    useOverlayStore.getState().overlays.some((o) => o.id !== 'command-output')
  )
}

/** Ctrl chords that edit text, or that the command line handles itself. */
const INPUT_CTRL_KEYS = new Set([
  'a', 'c', 'v', 'x', 'z', 'y',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'Backspace', 'Delete', 'Home', 'End', 'Enter'
])

/**
 * Whether a key pressed inside the command line / quick filter should still
 * reach the panels: function keys, paging, Insert, and shortcut chords that
 * mean nothing to a text field.
 */
export function passesToPanel(e: KeyboardEvent): boolean {
  if (/^F\d{1,2}$/.test(e.key) || e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Insert') {
    return true
  }
  if (e.getModifierState?.('AltGraph')) return false // AltGr types characters
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (e.altKey && !e.ctrlKey) return key !== 'Enter'
  if (!e.ctrlKey) return false
  if (e.altKey) return false // Ctrl+Alt+letter: quick search, not from a text field
  // Ctrl+P / Ctrl+E belong to the command line unless Shift makes them a shortcut.
  if (!e.shiftKey && (key === 'p' || key === 'e')) return false
  return !INPUT_CTRL_KEYS.has(key)
}

export interface KeyboardNavActions {
  /** Called when Enter activates the cursor row. */
  onActivate?: (entry: { id: string; isContainer: boolean; name?: string }) => void
  /** Called when Backspace (or parent-row activation) navigates up. */
  onGoUp?: () => void
}

/**
 * Wire the global keyboard. Navigation primitives (arrows, space, enter,
 * numpad +/-/*) are handled inline because they need direct access to the
 * active tab's cursor/selection. Everything else goes through the
 * keybindings-store → command registry pipeline so menu clicks, F-key
 * shortcuts, and context-menu items share the same dispatch.
 */
export function useKeyboard(actions: KeyboardNavActions = {}): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      const activePanel = useAppStore.getState().activePanel
      const store = usePanelStore.getState()
      const tab = store.getActiveTab(activePanel)

      // Inline rename: let the input handle keys; Escape cancels rename.
      if (tab.renamingEntryId) {
        if (
          document.activeElement instanceof HTMLInputElement &&
          document.activeElement.classList.contains('inline-rename-input')
        ) {
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          store.clearInlineRename(activePanel)
          return
        }
      }

      // Don't handle keyboard when another input is focused.
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        // The command line is the exception: like Total Commander's, it never
        // takes the function keys or paging away from the panels — F5 still
        // copies with a half-typed command sitting there.
        // The quick filter gets the same treatment, and so do shortcut chords
        // (Alt+Left, Ctrl+U, Ctrl+Tab…): one stray letter in the command
        // line must not switch the keyboard off.
        const el = document.activeElement
        const panelInput =
          el.dataset.commandLine !== undefined || el.dataset.quickFilter !== undefined
        if (!(panelInput && passesToPanel(e))) {
          if (e.key === 'Escape') {
            ;(document.activeElement as HTMLElement).blur()
            e.preventDefault()
          }
          return
        }
      }

      // A dialog owns the keyboard while it is open: nothing below may move
      // the hidden cursor, navigate, or start a file operation behind it.
      // Escape still runs, so the overlay stack can close the dialog.
      if (e.key !== 'Escape' && isModalOpen()) return

      // Focused chrome keeps native behavior: Tab walks focus, Enter/Space
      // activate buttons (menus, fn-key bar, tabs), and keys inside an open
      // menu belong to the menu. Everything else still falls through to the
      // panel pipeline below — F5 etc. keep working while a button is focused.
      const ae = document.activeElement as HTMLElement | null
      const inMenu = !!ae?.closest?.('[role="menubar"], [role="menu"]')
      const isActivable =
        ae instanceof HTMLButtonElement ||
        ae instanceof HTMLSelectElement ||
        ae instanceof HTMLAnchorElement ||
        inMenu
      if (isActivable) {
        switch (e.key) {
          case 'Tab':
            return // native focus traversal
          case 'Enter':
          case ' ':
            return // native button activation
          case 'ArrowUp':
          case 'ArrowDown':
          case 'ArrowLeft':
          case 'ArrowRight':
          case 'Home':
          case 'End':
          case 'Escape':
            if (inMenu) return // MenuBar's capture handler owns these
            break
        }
      }

      // Navigation primitives: depend on panel cursor state, not reassignable.
      switch (e.key) {
        case 'Escape':
          e.preventDefault()
          // Top priority: overlay stack (top wins)
          const overlays = useOverlayStore.getState()
          if (overlays.overlays.length > 0) {
            overlays.dismissTop()
            return
          }
          // A quick filter on the active panel goes next.
          if (tab.filter) {
            store.setFilter(activePanel, '')
            return
          }
          // Then the keybinding (e.g. 'cancel' command) — and always stop any
          // running folder size calculations (this used to be unreachable,
          // because 'cancel' is always registered).
          const cancelAction = useKeybindingsStore.getState().matchAction(e)
          if (cancelAction) dispatchCommand(cancelAction)
          store.cancelFolderCalculations(activePanel)
          return

        case 'Tab':
          if (e.ctrlKey) break // Ctrl+Tab / Ctrl+Shift+Tab cycle tabs (keybinding)
          e.preventDefault()
          useAppStore.getState().toggleActivePanel()
          return

        case 'ArrowUp': {
          e.preventDefault()
          if (e.shiftKey) {
            const offset = parentOffset(tab)
            const entryIdx = tab.cursorIndex - offset
            if (entryIdx >= 0 && entryIdx < tab.entries.length) {
              store.toggleSelect(activePanel, tab.entries[entryIdx].id)
            }
          }
          store.setCursor(activePanel, tab.cursorIndex - 1)
          return
        }

        case 'ArrowDown': {
          e.preventDefault()
          if (e.shiftKey) {
            const offset = parentOffset(tab)
            const entryIdx = tab.cursorIndex - offset
            if (entryIdx >= 0 && entryIdx < tab.entries.length) {
              store.toggleSelect(activePanel, tab.entries[entryIdx].id)
            }
          }
          store.setCursor(activePanel, tab.cursorIndex + 1)
          return
        }

        case 'Home':
          e.preventDefault()
          store.setCursor(activePanel, 0)
          return

        case 'End':
          e.preventDefault()
          store.setCursor(activePanel, tab.entries.length - 1 + parentOffset(tab))
          return

        case 'PageUp':
          e.preventDefault()
          if (e.ctrlKey) {
            actions.onGoUp?.() // Ctrl+PgUp: parent directory
            return
          }
          store.setCursor(activePanel, Math.max(0, tab.cursorIndex - pageStep()))
          return

        case 'PageDown':
          if (!e.ctrlKey) {
            e.preventDefault()
            store.setCursor(activePanel, tab.cursorIndex + pageStep())
            return
          }
        // Ctrl+PgDn opens the entry under the cursor, exactly like Enter.
        // falls through
        case 'Enter': {
          e.preventDefault()
          if (e.ctrlKey && e.key === 'Enter') {
            // Ctrl+Enter / Ctrl+Shift+Enter: file name / full path → command line.
            insertIntoCommandLine(e.shiftKey ? 'path' : 'name')
            return
          }
          const offset = parentOffset(tab)
          const idx = tab.cursorIndex - offset
          if (tab.cursorIndex === 0 && hasParentEntry(tab)) {
            actions.onGoUp?.()
          } else if (idx >= 0 && idx < tab.entries.length) {
            const entry = tab.entries[idx]
            if (actions.onActivate) actions.onActivate(entry)
            else if (entry.isContainer) store.navigate(activePanel, entry.id)
          }
          return
        }

        case 'Backspace':
          e.preventDefault()
          actions.onGoUp?.()
          return

        case 'Insert': {
          e.preventDefault()
          const offset = parentOffset(tab)
          const idx = tab.cursorIndex - offset
          if (idx >= 0 && idx < tab.entries.length) {
            store.toggleSelect(activePanel, tab.entries[idx].id)
          }
          store.setCursor(activePanel, tab.cursorIndex + 1)
          return
        }

        case '+':
          if (e.code !== 'NumpadAdd') break
          e.preventDefault()
          if (e.ctrlKey) store.selectAll(activePanel)
          else if (e.altKey) store.selectSameExt(activePanel)
          else dispatchCommand('selectGroup')
          return

        case '-':
          if (e.code !== 'NumpadSubtract') break
          e.preventDefault()
          if (e.ctrlKey) store.deselectAll(activePanel)
          else dispatchCommand('unselectGroup')
          return

        case '*':
          if (e.code !== 'NumpadMultiply') break
          e.preventDefault()
          store.invertSelection(activePanel)
          return

        case ' ': {
          e.preventDefault()
          const offset = parentOffset(tab)
          const idx = tab.cursorIndex - offset
          store.spaceSelect(activePanel, idx)
          return
        }
      }

      // Fall through: try keybinding → command-registry dispatch.
      const action = useKeybindingsStore.getState().matchAction(e)
      if (action && dispatchCommand(action)) {
        e.preventDefault()
        return
      }

      // Nothing claimed the key. With no dialog in the way, the command line
      // takes it: Ctrl+P inserts the panel's path, and any printable key
      // starts a command right from the file list.
      if (inMenu) return
      if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        insertIntoCommandLine('dir')
        return
      }
      const altGr = e.getModifierState?.('AltGraph') === true
      // Ctrl+Alt+letter: quick search — open the filter starting with it.
      if (e.ctrlKey && e.altKey && !altGr && !e.metaKey && /^[\p{L}\p{N}]$/u.test(e.key)) {
        e.preventDefault()
        openQuickFilter(e.key)
        return
      }
      const plain = (!e.ctrlKey && !e.altKey) || altGr
      if (e.key.length === 1 && plain && !e.metaKey && !e.isComposing) {
        e.preventDefault()
        typeIntoCommandLine(e.key)
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [actions])
}
