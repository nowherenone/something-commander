import { create } from 'zustand'

export interface Keybinding {
  key: string
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
  action: string
}

const DEFAULT_KEYBINDINGS: Keybinding[] = [
  // Navigation primitives (handled inline in useKeyboard, listed here for docs/settings UI).
  { key: 'Tab', action: 'switchPanel' },
  { key: 'Enter', action: 'activate' },
  { key: 'Backspace', action: 'goUp' },
  { key: ' ', action: 'spaceSelect' },
  { key: 'Insert', action: 'insertSelect' },
  { key: 'Home', action: 'cursorHome' },
  { key: 'End', action: 'cursorEnd' },
  { key: 'PageUp', action: 'pageUp' },
  { key: 'PageDown', action: 'pageDown' },
  { key: 'Escape', action: 'cancel' },
  // Function-key commands — dispatched via the command registry.
  { key: 'F3', action: 'view' },
  { key: 'F4', action: 'edit' },
  { key: 'F5', action: 'copy' },
  { key: 'F5', alt: true, action: 'pack' },
  // Linux desktops (GNOME, Cinnamon, MATE…) take Alt+F5 and Alt+F7 for the
  // window manager before the app ever sees them: Alt+P, Alt+U and Ctrl+F
  // always reach us (menus show them there instead).
  { key: 'p', alt: true, action: 'pack' },
  { key: 'F6', action: 'move' },
  { key: 'F7', action: 'mkdir' },
  { key: 'F7', alt: true, action: 'search' },
  { key: 'f', ctrl: true, action: 'search' },
  { key: 'F2', action: 'rename' },
  { key: 'F6', shift: true, action: 'rename' },
  { key: 'F1', action: 'about' },
  { key: 'p', ctrl: true, shift: true, action: 'commandPalette' },
  { key: 'F4', shift: true, action: 'newFile' },
  { key: 'F5', shift: true, action: 'copyInPlace' },
  // Total Commander navigation.
  { key: 'ArrowLeft', alt: true, action: 'historyBack' },
  { key: 'ArrowRight', alt: true, action: 'historyForward' },
  { key: 'ArrowLeft', ctrl: true, action: 'openInLeft' },
  { key: 'ArrowRight', ctrl: true, action: 'openInRight' },
  { key: 'u', ctrl: true, action: 'swapPanels' },
  { key: 'z', alt: true, action: 'matchPanels' },
  { key: '\\', ctrl: true, action: 'goRoot' },
  { key: 'Tab', ctrl: true, action: 'nextTab' },
  { key: 'Tab', ctrl: true, shift: true, action: 'prevTab' },
  { key: 's', ctrl: true, action: 'quickFilter' },
  { key: 'F3', ctrl: true, action: 'sortByName' },
  { key: 'F4', ctrl: true, action: 'sortByExt' },
  { key: 'F5', ctrl: true, action: 'sortByDate' },
  { key: 'F6', ctrl: true, action: 'sortBySize' },
  { key: 'Enter', alt: true, action: 'properties' },
  { key: 'F8', action: 'delete' },
  { key: 'Delete', action: 'delete' },
  { key: 'F8', shift: true, action: 'deletePermanent' },
  { key: 'Delete', shift: true, action: 'deletePermanent' },
  { key: 'F9', action: 'settings' },
  { key: 'F10', action: 'quit' },
  { key: 'F9', alt: true, action: 'unpack' },
  { key: 'u', alt: true, action: 'unpack' },
  { key: 'F1', alt: true, action: 'driveMenuLeft' },
  { key: 'F2', alt: true, action: 'driveMenuRight' },
  // Alt+F1 / Alt+F2 / Alt+F8 belong to the window manager on Linux desktops.
  { key: '1', alt: true, action: 'driveMenuLeft' },
  { key: '2', alt: true, action: 'driveMenuRight' },
  // Ctrl-letter commands.
  { key: 'a', ctrl: true, action: 'selectAll' },
  { key: 'd', ctrl: true, action: 'driveMenu' },
  { key: 'd', ctrl: true, shift: true, action: 'deselectAll' },
  { key: 'i', ctrl: true, action: 'invertSelection' },
  { key: 't', ctrl: true, action: 'newTab' },
  { key: 'w', ctrl: true, action: 'closeTab' },
  { key: 'h', ctrl: true, action: 'toggleHidden' },
  { key: 'r', ctrl: true, action: 'refresh' },
  { key: 'm', ctrl: true, action: 'multiRename' },
  // Ctrl+C copies selected names (the entrenched clipboard convention).
  // Compare Directories moved to Ctrl+Shift+C — it never owned Ctrl+C.
  { key: 'c', ctrl: true, shift: true, action: 'compare' },
  { key: 'c', ctrl: true, action: 'copyNames' },
  { key: 'l', ctrl: true, action: 'focusAddressBar' },
  { key: '1', ctrl: true, action: 'viewBrief' },
  { key: '2', ctrl: true, action: 'viewTree' },
  { key: '3', ctrl: true, action: 'viewInfo' },
  { key: 'q', ctrl: true, action: 'viewQuickview' },
  // Command line (Total Commander parity). Ctrl+Enter used to rename; rename
  // is F2 only now and the chord pastes the cursor name instead.
  { key: 'e', ctrl: true, action: 'focusCommandLine' },
  { key: 'Enter', ctrl: true, action: 'cmdlinePasteName' },
  { key: 'Enter', ctrl: true, shift: true, action: 'cmdlinePastePath' },
  { key: 'p', ctrl: true, action: 'cmdlinePasteDir' },
  { key: 'F8', alt: true, action: 'cmdlineHistory' },
  { key: 'h', alt: true, action: 'cmdlineHistory' }
]

/** Actions added with the command-line upgrade (v4 migration marker set). */
const CMDLINE_ACTIONS = [
  'focusCommandLine',
  'cmdlinePasteName',
  'cmdlinePastePath',
  'cmdlinePasteDir',
  'cmdlineHistory'
]

interface KeybindingsState {
  bindings: Keybinding[]
  updateBinding: (index: number, binding: Keybinding) => void
  resetBindings: () => void
  /** Return the action id whose binding matches the event, or null. */
  matchAction: (e: KeyboardEvent) => string | null
}

function bindingKey(b: Keybinding): string {
  return `${b.key}|${!!b.ctrl}|${!!b.alt}|${!!b.shift}`
}

/**
 * Bring a saved binding list up to date with the defaults. A saved array
 * replaces the defaults wholesale, so commands added in code would otherwise
 * never reach users who have a stored copy.
 *  - v2: Ctrl+C is copyNames (was compare); compare moved to Ctrl+Shift+C.
 *  - v3: Ctrl+Enter no longer renames (it feeds the command line).
 *  - Any default whose action the saved list doesn't mention is appended,
 *    unless the user already gave that chord to something else.
 *  - v4: Alt+Enter → properties (picked up by the general append below).
 */
export function migrateBindings(saved: Keybinding[]): Keybinding[] {
  const stale = new Set([
    bindingKey({ key: 'c', ctrl: true, action: 'compare' }),
    bindingKey({ key: 'Enter', ctrl: true, action: 'rename' })
  ])
  const filtered = saved.filter(
    (b) => !(stale.has(bindingKey(b)) && (b.action === 'compare' || b.action === 'rename'))
  )
  const chords = new Set(filtered.map(bindingKey))
  const actions = new Set(filtered.map((b) => b.action))
  const additions = DEFAULT_KEYBINDINGS.filter(
    (b) => !actions.has(b.action) && !chords.has(bindingKey(b))
  )
  return additions.length > 0 ? [...filtered, ...additions] : filtered
}

/**
 * v4: command-line chords. A saved blob that has none of the command-line
 * actions predates them: drop its Ctrl+Enter → rename (rename stays on F2)
 * and append the new defaults whose chords are still free. Blobs that already
 * know a command-line action are left alone, so a user who later rebinds
 * Ctrl+Enter back to rename keeps it.
 */
export function migrateCmdlineBindings(saved: Keybinding[]): Keybinding[] {
  if (saved.some((b) => CMDLINE_ACTIONS.includes(b.action))) return saved
  const stale = bindingKey({ key: 'Enter', ctrl: true, action: 'rename' })
  const filtered = saved.filter((b) => !(b.action === 'rename' && bindingKey(b) === stale))
  const present = new Set(filtered.map(bindingKey))
  const additions = DEFAULT_KEYBINDINGS.filter(
    (b) => CMDLINE_ACTIONS.includes(b.action) && !present.has(bindingKey(b))
  )
  return [...filtered, ...additions]
}

/**
 * Chords added as a second way to reach a command whose classic key the
 * desktop may swallow. Appended ONCE to a saved list (marker below), and only
 * where the chord is still free — a user who later moves them keeps the move.
 */
export const DESKTOP_SAFE_ADDITIONS: readonly Keybinding[] = [
  { key: 'p', alt: true, action: 'pack' },
  { key: 'u', alt: true, action: 'unpack' },
  { key: 'f', ctrl: true, action: 'search' },
  { key: '1', alt: true, action: 'driveMenuLeft' },
  { key: '2', alt: true, action: 'driveMenuRight' },
  { key: 'h', alt: true, action: 'cmdlineHistory' }
]
const DESKTOP_SAFE_MARKER = 'sc-keybindings-desktop-safe-v2'

export function migrateDesktopSafeBindings(saved: Keybinding[]): Keybinding[] {
  const chords = new Set(saved.map(bindingKey))
  const additions = DESKTOP_SAFE_ADDITIONS.filter((b) => !chords.has(bindingKey(b)))
  return additions.length > 0 ? [...saved, ...additions] : saved
}

function loadBindings(): Keybinding[] {
  try {
    const saved = localStorage.getItem('flemanager-keybindings')
    if (saved) {
      const parsed = JSON.parse(saved) as Keybinding[]
      if (Array.isArray(parsed) && parsed.length > 0) {
        let out = migrateCmdlineBindings(migrateBindings(parsed))
        if (!localStorage.getItem(DESKTOP_SAFE_MARKER)) {
          out = migrateDesktopSafeBindings(out)
          localStorage.setItem(DESKTOP_SAFE_MARKER, '1')
          localStorage.setItem('flemanager-keybindings', JSON.stringify(out))
        }
        return out
      }
    }
    localStorage.setItem(DESKTOP_SAFE_MARKER, '1')
  } catch { /* ignore */ }
  return [...DEFAULT_KEYBINDINGS]
}

/**
 * The key a chord names, whatever keyboard layout is active: a single
 * character comes back lower-cased, and a letter or digit typed on another
 * layout (Russian "з" on the P key) comes back as the Latin key it sits on,
 * so Alt+P / Ctrl+F work without switching layouts first.
 */
export function chordKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (e.key.length !== 1) return e.key
  const k = e.key.toLowerCase()
  if (/^[\x20-\x7e]$/.test(k)) return k
  const m = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? '')
  return m ? (m[1] ?? m[2]).toLowerCase() : k
}

function matchBinding(bindings: Keybinding[], e: KeyboardEvent): string | null {
  // Single-char keys compare case-insensitively so Shift+letter combos match
  // lowercase bindings ("D" with shiftKey → binding key "d").
  const k = chordKey(e)
  for (const b of bindings) {
    if (
      k === b.key &&
      !!e.ctrlKey === !!b.ctrl &&
      !!e.altKey === !!b.alt &&
      !!e.shiftKey === !!b.shift
    ) {
      return b.action
    }
  }
  return null
}

export const useKeybindingsStore = create<KeybindingsState>((set, get) => ({
  bindings: loadBindings(),

  updateBinding: (index, binding) => {
    set((s) => {
      const newBindings = [...s.bindings]
      newBindings[index] = binding
      localStorage.setItem('flemanager-keybindings', JSON.stringify(newBindings))
      return { bindings: newBindings }
    })
  },

  resetBindings: () => {
    localStorage.removeItem('flemanager-keybindings')
    set({ bindings: [...DEFAULT_KEYBINDINGS] })
  },


  matchAction: (e) => matchBinding(get().bindings, e)
}))

export { DEFAULT_KEYBINDINGS }
