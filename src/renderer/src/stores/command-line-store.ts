import { create } from 'zustand'
import { useAppStore } from './app-store'
import { usePanelStore, parentOffset } from './panel-store'
import { appendArg, quoteArg } from '../utils/command-line'

const HISTORY_KEY = 'commander-command-history'
const HISTORY_MAX = 100

function loadHistory(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

interface CommandLineState {
  text: string
  /** Summoned by typing in a panel: shown even when the View setting hides it. */
  summoned: boolean
  /** Bumped whenever the input should take focus (caret to the end). */
  focusRequest: number
  /** Most recent first. */
  history: string[]
  /** Output of the last command, shown in the drawer above the line. */
  output: { text: string; isError: boolean } | null

  setText: (text: string) => void
  /** Add text typed/inserted from a file panel and move focus to the line. */
  feed: (next: (line: string) => string) => void
  /** Empty the line and hand the keyboard back to the panels. */
  dismiss: () => void
  setOutput: (output: { text: string; isError: boolean } | null) => void
  remember: (command: string) => void
}

export const useCommandLineStore = create<CommandLineState>((set) => ({
  text: '',
  summoned: false,
  focusRequest: 0,
  history: loadHistory(),
  output: null,

  setText: (text) => set({ text }),
  feed: (next) =>
    set((s) => ({ text: next(s.text), summoned: true, focusRequest: s.focusRequest + 1 })),
  dismiss: () => set({ text: '', summoned: false }),
  setOutput: (output) => set({ output }),
  remember: (command) =>
    set((s) => {
      const history = [command, ...s.history.filter((h) => h !== command)].slice(0, HISTORY_MAX)
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(history))
      } catch {
        /* history just won't persist */
      }
      return { history }
    })
}))

function isWindows(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.platform?.startsWith('Win')
}

/** A printable key pressed in a file panel starts (or continues) a command. */
export function typeIntoCommandLine(char: string): void {
  useCommandLineStore.getState().feed((line) => line + char)
}

/**
 * Total Commander's insert shortcuts: `name` (Ctrl+Enter) and `path`
 * (Ctrl+Shift+Enter) take the entry under the cursor, `dir` (Ctrl+P) the
 * active panel's directory. Returns false when there is nothing to insert.
 */
export function insertIntoCommandLine(what: 'name' | 'path' | 'dir'): boolean {
  const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
  let piece: string
  if (what === 'dir') {
    piece = tab.locationDisplay || ''
  } else {
    const entry = tab.entries[tab.cursorIndex - parentOffset(tab)]
    if (!entry) return false
    piece = what === 'name' ? entry.name : entry.id
  }
  if (!piece) return false
  const quoted = quoteArg(piece, isWindows())
  useCommandLineStore.getState().feed((line) => appendArg(line, quoted))
  return true
}
