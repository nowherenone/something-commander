import type { Keybinding } from '../stores/keybindings-store'

/**
 * Human-readable names for every command. One list feeds the command palette
 * and the keybinding editor, so a command shows up in both the moment it is
 * added here.
 */
export interface CommandInfo {
  id: string
  label: string
  group: 'File' | 'Navigate' | 'Select' | 'View' | 'Tools' | 'Command line'
}

export const COMMANDS: ReadonlyArray<CommandInfo> = [
  { id: 'open', label: 'Open', group: 'File' },
  { id: 'view', label: 'View file', group: 'File' },
  { id: 'edit', label: 'Edit file', group: 'File' },
  { id: 'newFile', label: 'New file…', group: 'File' },
  { id: 'copy', label: 'Copy to other panel', group: 'File' },
  { id: 'copyInPlace', label: 'Copy in this folder (new name)', group: 'File' },
  { id: 'move', label: 'Move to other panel', group: 'File' },
  { id: 'mkdir', label: 'New folder…', group: 'File' },
  { id: 'rename', label: 'Rename', group: 'File' },
  { id: 'delete', label: 'Delete (to trash)', group: 'File' },
  { id: 'deletePermanent', label: 'Delete permanently', group: 'File' },
  { id: 'pack', label: 'Pack into archive…', group: 'File' },
  { id: 'unpack', label: 'Unpack archive…', group: 'File' },
  { id: 'copyNames', label: 'Copy names to clipboard', group: 'File' },
  { id: 'properties', label: 'Properties', group: 'File' },
  { id: 'quit', label: 'Quit', group: 'File' },

  { id: 'historyBack', label: 'Back', group: 'Navigate' },
  { id: 'historyForward', label: 'Forward', group: 'Navigate' },
  { id: 'goRoot', label: 'Go to root', group: 'Navigate' },
  { id: 'focusAddressBar', label: 'Edit path', group: 'Navigate' },
  { id: 'quickFilter', label: 'Quick filter', group: 'Navigate' },
  { id: 'openInLeft', label: 'Open folder in left panel', group: 'Navigate' },
  { id: 'openInRight', label: 'Open folder in right panel', group: 'Navigate' },
  { id: 'matchPanels', label: 'Other panel = this folder', group: 'Navigate' },
  { id: 'swapPanels', label: 'Swap panels', group: 'Navigate' },
  { id: 'driveMenu', label: 'Drives & bookmarks', group: 'Navigate' },
  { id: 'driveMenuLeft', label: 'Drives & bookmarks (left)', group: 'Navigate' },
  { id: 'driveMenuRight', label: 'Drives & bookmarks (right)', group: 'Navigate' },
  { id: 'newTab', label: 'New tab', group: 'Navigate' },
  { id: 'closeTab', label: 'Close tab', group: 'Navigate' },
  { id: 'nextTab', label: 'Next tab', group: 'Navigate' },
  { id: 'prevTab', label: 'Previous tab', group: 'Navigate' },

  { id: 'selectAll', label: 'Select all', group: 'Select' },
  { id: 'deselectAll', label: 'Unselect all', group: 'Select' },
  { id: 'invertSelection', label: 'Invert selection', group: 'Select' },
  { id: 'selectGroup', label: 'Select group…', group: 'Select' },
  { id: 'unselectGroup', label: 'Unselect group…', group: 'Select' },
  { id: 'selectSameExt', label: 'Select same extension', group: 'Select' },

  { id: 'refresh', label: 'Reread folder', group: 'View' },
  { id: 'toggleHidden', label: 'Show / hide hidden files', group: 'View' },
  { id: 'sortByName', label: 'Sort by name', group: 'View' },
  { id: 'sortByExt', label: 'Sort by extension', group: 'View' },
  { id: 'sortByDate', label: 'Sort by date', group: 'View' },
  { id: 'sortBySize', label: 'Sort by size', group: 'View' },
  { id: 'viewBrief', label: 'File list view', group: 'View' },
  { id: 'viewTree', label: 'Tree view', group: 'View' },
  { id: 'viewInfo', label: 'Info view', group: 'View' },
  { id: 'viewQuickview', label: 'Quick view', group: 'View' },
  { id: 'toggleCommandLine', label: 'Show / hide command line', group: 'View' },
  { id: 'focusCommandLine', label: 'Focus command line', group: 'Command line' },
  { id: 'cmdlinePasteName', label: 'Paste name into command line', group: 'Command line' },
  { id: 'cmdlinePastePath', label: 'Paste full path into command line', group: 'Command line' },
  { id: 'cmdlinePasteDir', label: 'Paste current folder into command line', group: 'Command line' },
  { id: 'cmdlineHistory', label: 'Command line history', group: 'Command line' },
  { id: 'setBottomFnkeys', label: 'Show / hide function key bar', group: 'View' },

  { id: 'commandPalette', label: 'Command palette', group: 'Tools' },
  { id: 'search', label: 'Search files…', group: 'Tools' },
  { id: 'compare', label: 'Compare folders', group: 'Tools' },
  { id: 'multiRename', label: 'Multi-rename…', group: 'Tools' },
  { id: 'networkConnections', label: 'Network connections…', group: 'Tools' },
  { id: 'pluginManager', label: 'Plugin manager', group: 'Tools' },
  { id: 'settings', label: 'Settings', group: 'Tools' },
  { id: 'checkForUpdates', label: 'Check for updates', group: 'Tools' },
  { id: 'about', label: 'Help / About', group: 'Tools' }
]

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c]))

/** Keys handled inline by the panel keyboard (not remappable). */
const PRIMITIVE_LABELS: Record<string, string> = {
  switchPanel: 'Switch panel',
  activate: 'Open / enter folder',
  goUp: 'Parent folder',
  spaceSelect: 'Select + folder size',
  insertSelect: 'Select and move down',
  cursorHome: 'First file',
  cursorEnd: 'Last file',
  pageUp: 'Page up',
  pageDown: 'Page down',
  cancel: 'Cancel / close'
}

/**
 * Commands that act on the file list's cursor or selection. They are refused
 * while the active panel shows a tree, info page or quick view instead of the
 * list: nobody should delete, copy or select a row they cannot see.
 */
const LIST_ONLY_COMMANDS = new Set([
  'open', 'view', 'edit', 'copy', 'copyInPlace', 'move', 'rename', 'delete', 'deletePermanent',
  'pack', 'unpack', 'copyNames', 'multiRename', 'properties',
  'selectAll', 'deselectAll', 'invertSelection', 'selectGroup', 'unselectGroup', 'selectSameExt',
  'openInLeft', 'openInRight', 'quickFilter',
  'sortByName', 'sortByExt', 'sortByDate', 'sortBySize'
])

export function isListOnlyCommand(actionId: string): boolean {
  return LIST_ONLY_COMMANDS.has(actionId)
}

export function isRemappable(actionId: string): boolean {
  return !(actionId in PRIMITIVE_LABELS)
}

export function commandLabel(actionId: string): string {
  return BY_ID.get(actionId)?.label ?? PRIMITIVE_LABELS[actionId] ?? actionId
}

const KEY_NAMES: Record<string, string> = {
  ' ': 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Delete: 'Del',
  Insert: 'Ins',
  PageUp: 'PgUp',
  PageDown: 'PgDn'
}

export function formatChord(b: Pick<Keybinding, 'key' | 'ctrl' | 'alt' | 'shift'>): string {
  const key = KEY_NAMES[b.key] ?? (b.key.length === 1 ? b.key.toUpperCase() : b.key)
  return [b.ctrl && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift', key].filter(Boolean).join('+')
}

/**
 * Chords that Linux desktops (GNOME, Cinnamon, MATE, Xfce, KDE) bind to the
 * window manager by default: the key press never reaches the app, only the
 * Alt around it does. (Alt+F9 minimizes on MATE and Xfce.)
 */
const LINUX_DESKTOP_CHORDS = new Set([
  'Alt+F1', 'Alt+F2', 'Alt+F3', 'Alt+F4', 'Alt+F5', 'Alt+F6', 'Alt+F7', 'Alt+F8', 'Alt+F9', 'Alt+F10',
  'Alt+Space', 'Alt+Esc', 'Alt+Tab'
])

export function isLinuxDesktop(): boolean {
  const p = (typeof navigator !== 'undefined' && navigator.platform) || ''
  return p.startsWith('Linux')
}

/** Whether the desktop is likely to take this chord before the app sees it. */
export function desktopTakesChord(
  b: Pick<Keybinding, 'key' | 'ctrl' | 'alt' | 'shift'>,
  linux: boolean = isLinuxDesktop()
): boolean {
  return linux && LINUX_DESKTOP_CHORDS.has(formatChord(b))
}

/**
 * The chord to show for an action, formatted — or '' when unbound. The first
 * binding wins, except that one the desktop swallows gives way to another
 * binding of the same action that actually reaches the app.
 */
export function chordFor(
  actionId: string,
  bindings: ReadonlyArray<Keybinding>,
  linux: boolean = isLinuxDesktop()
): string {
  const all = bindings.filter((x) => x.action === actionId)
  const b = all.find((x) => !desktopTakesChord(x, linux)) ?? all[0]
  return b ? formatChord(b) : ''
}

/**
 * Subsequence match score for the palette: higher is better, -1 is no match.
 * Rewards matches at word starts and consecutive runs, so "cpn" finds
 * "Copy names" before "Compare folders".
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return 0
  const t = text.toLowerCase()
  let score = 0
  let ti = 0
  let streak = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found < 0) return -1
    const wordStart = found === 0 || /[\s/\\._-]/.test(t[found - 1])
    streak = found === ti ? streak + 1 : 0
    score += 1 + (wordStart ? 3 : 0) + streak * 2
    ti = found + 1
  }
  return score - t.length * 0.01
}

/**
 * Chords that belong to list navigation and stay there. Any OTHER chord on
 * these keys (Alt+Home, Ctrl+Shift+Tab, Alt+Insert…) is free: a bound chord
 * wins over the panel's built-in handling (see useKeyboard).
 */
const RESERVED_CHORDS = new Set(
  [
    'Tab', 'Enter', 'Escape', 'Backspace', ' ', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
    'ArrowUp', 'ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowDown',
    'Shift+Home', 'Shift+End', 'Shift+PageUp', 'Shift+PageDown',
    'Shift+Tab', 'Shift+Enter', 'Shift+ ', 'Shift+Insert', 'Shift+Backspace',
    'Ctrl+Enter', 'Ctrl+Shift+Enter', 'Ctrl+p', 'Ctrl+PageUp', 'Ctrl+PageDown'
  ].map((c) => c.toLowerCase())
)

/** Whether a chord is one of the fixed list-navigation keys. */
export function isReservedChord(chord: Pick<Keybinding, 'key' | 'ctrl' | 'alt' | 'shift'>): boolean {
  const id = [chord.ctrl && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', chord.key]
    .filter(Boolean)
    .join('+')
    .toLowerCase()
  return RESERVED_CHORDS.has(id)
}

/**
 * Why a chord can't be assigned to `index`, or null when it is fine.
 * Refused: keys the panel handles itself, bare printable keys (they start a
 * command line), and chords another command already owns.
 */
export function chordProblem(
  chord: Pick<Keybinding, 'key' | 'ctrl' | 'alt' | 'shift'>,
  index: number,
  bindings: ReadonlyArray<Keybinding>
): string | null {
  const id = [chord.ctrl && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', chord.key]
    .filter(Boolean)
    .join('+')
    .toLowerCase()
  if (RESERVED_CHORDS.has(id)) return `${formatChord(chord)} is reserved for navigation`
  if (chord.key.length === 1 && !chord.ctrl && !chord.alt) {
    return 'Plain keys type into the command line — add Ctrl or Alt'
  }
  const taken = bindings.find(
    (b, i) =>
      i !== index &&
      b.key === chord.key &&
      !!b.ctrl === !!chord.ctrl &&
      !!b.alt === !!chord.alt &&
      !!b.shift === !!chord.shift
  )
  return taken ? `${formatChord(chord)} is already ${commandLabel(taken.action)}` : null
}
