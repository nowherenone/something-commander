import { create } from 'zustand'
import { useAppStore } from './app-store'
import { usePanelStore, parentOffset } from './panel-store'
import { appendArg, quoteArg } from '../utils/command-line'
import { showToast } from '../components/layout/Toast'
import { isModalOpen } from '../hooks/useKeyboard'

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
  /** Position in `history` while recalling (-1 = the line being typed). */
  historyIndex: number
  /** What was being typed before recall started; restored below the newest entry. */
  draft: string
  /** The command currently executing, if any. */
  running: { id: string; command: string } | null

  setText: (text: string) => void
  /** Add text typed/inserted from a file panel and move focus to the line. */
  feed: (next: (line: string) => string) => void
  /** Empty the line and hand the keyboard back to the panels. */
  dismiss: () => void
  setOutput: (output: { text: string; isError: boolean } | null) => void
  remember: (command: string) => void
  /** Step through history (1 = older, -1 = newer) and show the line. Returns false when there is none. */
  recall: (direction: 1 | -1) => boolean
  setRunning: (running: { id: string; command: string } | null) => void
}

export const useCommandLineStore = create<CommandLineState>((set, get) => ({
  text: '',
  summoned: false,
  focusRequest: 0,
  history: loadHistory(),
  output: null,

  historyIndex: -1,
  draft: '',
  running: null,

  setText: (text) => set({ text, historyIndex: -1 }),
  feed: (next) =>
    set((s) => ({
      text: next(s.text),
      summoned: true,
      focusRequest: s.focusRequest + 1,
      historyIndex: -1
    })),
  dismiss: () => set({ text: '', summoned: false, historyIndex: -1 }),
  setOutput: (output) => set({ output }),
  setRunning: (running) => set({ running }),
  recall: (direction) => {
    const s = get()
    if (s.history.length === 0) return false
    const draft = s.historyIndex === -1 ? s.text : s.draft
    const next = Math.max(-1, Math.min(s.historyIndex + direction, s.history.length - 1))
    set({
      draft,
      historyIndex: next,
      text: next === -1 ? draft : s.history[next],
      summoned: true,
      focusRequest: s.focusRequest + 1
    })
    return true
  },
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

const LOCAL = 'local-filesystem'

/**
 * Total Commander's insert shortcuts: `name` (Ctrl+Enter) and `path`
 * (Ctrl+Shift+Enter) take the entry under the cursor, `dir` (Ctrl+P) the
 * active panel's directory. Returns false when there is nothing to insert.
 *
 * Only text a shell can use is ever inserted. Inside an archive, on a network
 * panel or on the Filesystems page the internal ids (`x.zip::a.txt`,
 * `user@host::/dir`) and labels (`[x.zip]`, `Filesystems`, `~ (name)`) mean
 * nothing to a command, so:
 *  - Filesystems page: a row's real folder path stands in for name and path;
 *  - elsewhere: the plain file name still works for `name`; `path` / `dir`
 *    insert nothing and say why.
 */
export function insertIntoCommandLine(what: 'name' | 'path' | 'dir'): boolean {
  const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
  const local = tab.pluginId === LOCAL
  const home = local && tab.locationId === null
  let piece = ''
  if (what === 'dir') {
    if (local && !home) piece = tab.locationId || ''
  } else {
    const entry = tab.entries[tab.cursorIndex - parentOffset(tab)]
    if (!entry) return false
    if (home) piece = isAbsoluteLocalPath(entry.id) ? entry.id : ''
    else if (what === 'name') piece = entry.name
    else if (local) piece = entry.id
  }
  if (!piece) {
    if (!local) {
      showToast(
        tab.pluginId === 'archive'
          ? 'Files inside an archive have no path a command can use'
          : 'This panel has no local path to insert'
      )
    }
    return false
  }
  const quoted = quoteArg(piece, isWindows())
  useCommandLineStore.getState().feed((line) => appendArg(line, quoted))
  return true
}

function isAbsoluteLocalPath(id: string): boolean {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(id) && !id.includes('::')
}

/**
 * History works straight from the file list, as in Total Commander: Ctrl+Up /
 * Ctrl+E bring back the previous command and Ctrl+Down steps forward again,
 * without having to type a character first to wake the command line.
 * (Once the line has focus, CommandLine handles the same keys itself.)
 */
export function handlePanelHistoryKey(e: KeyboardEvent): boolean {
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return false
  // Viewer / editor windows load the same bundle but have no command line.
  if (/^#\/(viewer|editor)\b/.test(window.location?.hash || '')) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const direction = key === 'ArrowUp' || key === 'e' ? 1 : key === 'ArrowDown' ? -1 : 0
  if (direction === 0) return false
  const active = document.activeElement as HTMLElement | null
  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    active?.isContentEditable ||
    active?.closest?.('[role="menubar"], [role="menu"]')
  ) {
    return false
  }
  if (isModalOpen()) return false
  const store = useCommandLineStore.getState()
  // Ctrl+Down with nothing recalled has nothing newer to show.
  if (direction === -1 && store.historyIndex === -1) return false
  if (!store.recall(direction)) return false
  e.preventDefault()
  e.stopPropagation()
  return true
}

let historyKeysInstalled = false
/** Idempotent; the listener runs in the capture phase, ahead of the panel keyboard. */
export function installPanelHistoryKeys(): void {
  if (historyKeysInstalled || typeof window === 'undefined') return
  historyKeysInstalled = true
  window.addEventListener('keydown', (e) => void handlePanelHistoryKey(e), true)
}
installPanelHistoryKeys()
