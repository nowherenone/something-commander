import { useEffect } from 'react'
import { useAppStore, activePanelShowsList } from '../stores/app-store'
import {
  usePanelStore,
  parentOffset,
  hasParentEntry,
  maxCursorIndex,
  homeBookmarks
} from '../stores/panel-store'
import { useKeybindingsStore, chordKey } from '../stores/keybindings-store'
import { TEXT_VIEW_SELECT_ALL } from '../components/FileContentView'
import { isListOnlyCommand, isRemappable, isReservedChord } from '../commands/catalog'
import { useOverlayStore } from '../stores/overlay-store'
import { useSettingsStore } from '../stores/settings-store'
import { dispatchCommand } from '../commands/registry'
import { isTypeToCmdlineKey, typeIntoCommandLine } from '../commands/cmdline-commands'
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

/**
 * Whether rows of this tab can be marked. The Filesystems page (no folder)
 * lists drives and bookmarks: nothing there can be copied or deleted, so
 * Ctrl+A, Space, Insert, Num +/-/* mark nothing.
 */
export function canMarkIn(tab: { locationId: string | null }): boolean {
  return tab.locationId !== null
}

/** A modal dialog (or any overlay except the command output) is open. */
export function isModalOpen(): boolean {
  return (
    !!document.querySelector('[aria-modal="true"]') ||
    useOverlayStore.getState().overlays.some((o) => o.id !== 'command-output')
  )
}

/**
 * Keys that move the file list's cursor, change its selection or open the row
 * under it. They do nothing while the list is not on screen (tree / info /
 * quick view): an invisible cursor must never be moved, marked or opened.
 */
function isListKey(e: KeyboardEvent): boolean {
  switch (e.key) {
    case 'ArrowUp':
    case 'ArrowDown':
    case 'Home':
    case 'End':
    case 'PageDown':
    case 'Enter':
    case 'Insert':
    case ' ':
      return true
    case 'PageUp':
      return !e.ctrlKey // Ctrl+PgUp is "parent folder", which every view has
    case '+':
    case '-':
    case '*':
      return e.code.startsWith('Numpad')
    default:
      return false
  }
}

/**
 * Whether a click's focus should be handed back to the panels. A mouse click
 * on chrome (a tab, the + button, the drive button, a menu…) leaves DOM focus
 * on that control; Enter and Space would then re-press it instead of opening
 * the file under the cursor, and Tab would walk the chrome instead of
 * switching panels. Text fields, anything inside a dialog and the items of an
 * open menu keep their focus.
 */
export function shouldReleaseFocus(el: Element | null): boolean {
  if (!(el instanceof HTMLElement) || el === document.body) return false
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return false
  }
  if (el.isContentEditable) return false
  if (el.closest('[aria-modal="true"]')) return false
  // An item inside a dropdown that is still open belongs to that menu.
  if (el.closest('[role="menu"]')) return false
  return true
}

/** The file preview (FileContentView) holding the text selection, if any. */
function selectedTextView(): HTMLElement | null {
  const sel = typeof document !== 'undefined' ? document.getSelection() : null
  if (!sel || sel.isCollapsed || !sel.anchorNode) return null
  const el = sel.anchorNode.nodeType === Node.TEXT_NODE ? sel.anchorNode.parentElement : (sel.anchorNode as Element)
  return (el?.closest?.('[data-text-view]') as HTMLElement | null) ?? null
}

function textViewHasSelection(): boolean {
  return selectedTextView() !== null
}

/** Give the keyboard back to the panels: drop focus from whatever chrome holds it. */
export function releaseFocusToPanels(): void {
  const el = document.activeElement
  if (shouldReleaseFocus(el)) (el as HTMLElement).blur()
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
  const key = chordKey(e)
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

      // Don't handle keyboard when another input is focused. The event target
      // is checked too: a key that started in an input (e.g. Enter in the
      // command line) must never reach the panel even if focus moved meanwhile.
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        // The command line is the exception: like Total Commander's, it never
        // takes the function keys or paging away from the panels — F5 still
        // copies with a half-typed command sitting there.
        // The quick filter gets the same treatment, and so do shortcut chords
        // (Alt+Left, Ctrl+U, Ctrl+Tab…): one stray letter in the command
        // line must not switch the keyboard off.
        const el = document.activeElement as HTMLElement
        const panelInput =
          el.dataset.commandLine !== undefined || el.dataset.quickFilter !== undefined
        if (!(panelInput && passesToPanel(e))) {
          if (e.key === 'Escape') {
            e.preventDefault()
            // Inside a dialog, Esc closes the dialog in ONE press — it used to
            // take two (the first only blurred the field).
            const overlays = useOverlayStore.getState()
            const top = overlays.overlays[overlays.overlays.length - 1]
            if (el.closest('[aria-modal="true"]') && top && top.id !== 'command-output') {
              overlays.dismissTop()
              return
            }
            ;(document.activeElement as HTMLElement).blur()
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
            if (inMenu) return // MenuBar's capture handler owns these
            if (e.ctrlKey) break // Ctrl+Tab: next tab (keybinding)
            // Focus that ended up on chrome (a toolbar / fn-key / tab button)
            // never walks on through more chrome: Tab is the panels' key —
            // the button lets go and the panels switch, as anywhere else.
            e.preventDefault()
            ae?.blur()
            useAppStore.getState().toggleActivePanel()
            return
          case 'Escape':
            if (inMenu) return // MenuBar's capture handler owns these
            // Esc hands the keyboard back to the panels.
            if (!isModalOpen()) ae?.blur()
            break
          case 'Enter':
          case ' ':
            return // native button activation
          case 'ArrowUp':
          case 'ArrowDown':
          case 'ArrowLeft':
          case 'ArrowRight':
          case 'Home':
          case 'End':
            if (inMenu) return // MenuBar's capture handler owns these
            break
        }
      }

      // Ctrl+C / Ctrl+A over text selected in a file preview (quick view)
      // copy / select that text, not the panel's file names.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && textViewHasSelection()) {
        const k = chordKey(e).toLowerCase()
        if (k === 'c' || k === 'insert') return
        if (k === 'a') {
          // Select all of the previewed file's text.
          e.preventDefault()
          selectedTextView()?.dispatchEvent(new CustomEvent(TEXT_VIEW_SELECT_ALL))
          return
        }
      }

      // A chord the user (or the defaults) bound to a command wins over the
      // built-in navigation below — only the bare list keys are fixed.
      const listVisible = activePanelShowsList()
      if (e.key !== 'Escape') {
        const bound = useKeybindingsStore.getState().matchAction(e)
        if (
          bound &&
          isRemappable(bound) &&
          !isReservedChord({ key: chordKey(e), ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
        ) {
          if (!listVisible && isListOnlyCommand(bound)) {
            e.preventDefault()
            return
          }
          if (dispatchCommand(bound)) {
            e.preventDefault()
            return
          }
        }
      }

      // The file list is not on screen (tree / info / quick view): its hidden
      // cursor and selection are off limits.
      if (!listVisible && isListKey(e)) {
        e.preventDefault()
        return
      }

      /** Shift+Home/End/PgUp/PgDn: mark every row the cursor passes over. */
      const moveCursor = (target: number): void => {
        const to = Math.max(0, Math.min(target, maxCursorIndex(tab)))
        if (e.shiftKey && to !== tab.cursorIndex && canMarkIn(tab)) {
          const offset = parentOffset(tab)
          store.selectRange(activePanel, tab.cursorIndex - offset, to - offset)
        }
        store.setCursor(activePanel, to)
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
          // A quick filter on the active panel goes next — only while the
          // list it narrows is on screen: Esc in tree / info view must not
          // silently drop a filter the user cannot see (it came back gone).
          if (tab.filter && listVisible) {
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
          if (e.shiftKey && canMarkIn(tab)) {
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
          if (e.shiftKey && canMarkIn(tab)) {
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
          moveCursor(0)
          return

        case 'End':
          e.preventDefault()
          moveCursor(maxCursorIndex(tab))
          return

        case 'PageUp':
          e.preventDefault()
          if (e.ctrlKey) {
            actions.onGoUp?.() // Ctrl+PgUp: parent directory
            return
          }
          moveCursor(tab.cursorIndex - pageStep())
          return

        case 'PageDown':
          if (!e.ctrlKey) {
            e.preventDefault()
            moveCursor(tab.cursorIndex + pageStep())
            return
          }
        // Ctrl+PgDn opens the entry under the cursor, exactly like Enter.
        // falls through
        case 'Enter': {
          e.preventDefault()
          if (e.ctrlKey) {
            // Ctrl(+Shift)+Enter: paste name/path into the command line (remappable).
            const ctrlAction = useKeybindingsStore.getState().matchAction(e)
            if (ctrlAction) dispatchCommand(ctrlAction)
            return
          }
          if (e.altKey) {
            // Alt+Enter = Properties (classic shortcut), remappable via keybindings.
            const altAction = useKeybindingsStore.getState().matchAction(e)
            if (altAction) dispatchCommand(altAction)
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
          } else if (tab.locationId === null) {
            // Home page: the rows after the drives are bookmarks (the ones
            // the quick filter left on screen).
            const bookmark = homeBookmarks(tab)[idx - tab.entries.length]
            if (bookmark) {
              store.navigateWithPlugin(activePanel, bookmark.pluginId || 'local-filesystem', bookmark.path)
            }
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
          if (canMarkIn(tab) && idx >= 0 && idx < tab.entries.length) {
            store.toggleSelect(activePanel, tab.entries[idx].id)
          }
          store.setCursor(activePanel, tab.cursorIndex + 1)
          return
        }

        case '+':
          if (e.code !== 'NumpadAdd') break
          e.preventDefault()
          if (!canMarkIn(tab)) return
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
          if (!canMarkIn(tab)) return
          store.invertSelection(activePanel)
          return

        case ' ': {
          e.preventDefault()
          if (!canMarkIn(tab)) return
          const offset = parentOffset(tab)
          const idx = tab.cursorIndex - offset
          store.spaceSelect(activePanel, idx)
          return
        }
      }

      // Fall through: try keybinding → command-registry dispatch.
      const action = useKeybindingsStore.getState().matchAction(e)
      if (action && !(isListOnlyCommand(action) && !listVisible) && dispatchCommand(action)) {
        e.preventDefault()
        return
      }

      // Nothing claimed the key. With no dialog or menu in the way:
      // Ctrl+Alt+letter starts a quick filter with that letter, and any
      // unbound printable key starts a command in the command line.
      if (inMenu) return
      const altGr = e.getModifierState?.('AltGraph') === true
      if (e.ctrlKey && e.altKey && !altGr && !e.metaKey && /^[\p{L}\p{N}]$/u.test(e.key)) {
        e.preventDefault()
        openQuickFilter(e.key)
        return
      }
      if (
        useOverlayStore.getState().overlays.length === 0 &&
        isTypeToCmdlineKey(e) &&
        typeIntoCommandLine(e.key)
      ) {
        e.preventDefault()
      }
    }

    // A real mouse click on chrome must not keep the keyboard: once the
    // click's own handlers have run, focus goes back to the panels. Keyboard
    // activation (detail === 0) keeps focus where the user put it.
    const onClick = (e: MouseEvent): void => {
      if (e.detail === 0) return
      setTimeout(releaseFocusToPanels, 0)
    }
    // Better still: a mouse press on a chrome button (tab, +, ≡, toolbar,
    // menu bar) never takes focus at all, so a key pressed right after the
    // click already reaches the panels. The click itself still fires.
    const onMouseDown = (e: MouseEvent): void => {
      if (e.button !== 0) return
      const control = (e.target as Element | null)?.closest?.('button, [role="tab"], [role="menuitem"]')
      if (control && shouldReleaseFocus(control)) e.preventDefault()
    }

    window.addEventListener('keydown', handler)
    window.addEventListener('click', onClick, true)
    window.addEventListener('mousedown', onMouseDown, true)
    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('mousedown', onMouseDown, true)
    }
  }, [actions])
}
