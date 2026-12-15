import { create } from 'zustand'

export type BottomBarMode = 'fnkeys' | 'status' | 'none'
export type SizeFormat = 'full' | 'short'
export type ThemeName = 'dark' | 'light' | 'classic' | 'monokai'

/**
 * Custom color overrides layered on top of the active theme. Keys are CSS
 * variable names (including the leading `--`). Only keys listed in
 * COLOR_OVERRIDE_KEYS are user-facing; other variables stay managed by the
 * theme sheet.
 */
export type ColorOverrides = Partial<Record<ColorOverrideKey, string>>

export const COLOR_OVERRIDE_KEYS = [
  '--bg-primary',
  '--bg-secondary',
  '--bg-panel',
  '--text-primary',
  '--text-secondary',
  '--bg-cursor',
  '--bg-selected',
  '--accent',
  '--border-color'
] as const
export type ColorOverrideKey = (typeof COLOR_OVERRIDE_KEYS)[number]

export interface ColorOverrideMeta {
  key: ColorOverrideKey
  label: string
}

/** UI labels for each overridable variable, in a sensible display order. */
export const COLOR_OVERRIDE_META: readonly ColorOverrideMeta[] = [
  { key: '--bg-primary', label: 'Background' },
  { key: '--bg-secondary', label: 'Secondary background' },
  { key: '--bg-panel', label: 'Panel background' },
  { key: '--text-primary', label: 'Text' },
  { key: '--text-secondary', label: 'Secondary text' },
  { key: '--bg-cursor', label: 'Cursor' },
  { key: '--bg-selected', label: 'Selection' },
  { key: '--accent', label: 'Accent' },
  { key: '--border-color', label: 'Border' }
]

export interface Settings {
  // Display
  fontSize: number
  rowHeight: number
  showHiddenFiles: boolean
  dateFormat: string
  fontFamily: string
  sizeFormat: SizeFormat

  // Layout
  bottomBar: BottomBarMode
  showCommandLine: boolean

  // Operations
  confirmDelete: boolean
  confirmOverwrite: boolean

  // Theme
  theme: ThemeName
  colorOverrides: ColorOverrides

  // Command line
  /** Blank = auto ($SHELL on macOS/Linux, pwsh → powershell on Windows). */
  shell: string
  /** Where Enter runs a command: a new terminal window, or the docked output pane. */
  commandTarget: 'terminal' | 'pane'
  /** Terminal program. Blank = the system's default. Not used on Windows. */
  terminal: string
  /** Height of the docked command output pane, px. */
  cmdlineOutputHeight: number

  // Updates
  autoCheckForUpdates: boolean
  autoDownloadUpdates: boolean

  // One-time UI flags
  /** The F-12 welcome hint (points at the fn-key bar) has been shown once. */
  firstRunHintShown: boolean
}

const DEFAULT_SETTINGS: Settings = {
  fontSize: 13,
  rowHeight: 24,
  showHiddenFiles: false,
  dateFormat: 'yyyy-MM-dd HH:mm',
  fontFamily: "'SF Mono', 'Cascadia Code', 'Menlo', 'Consolas', 'Fira Code', ui-monospace, monospace",
  // Dialogs, viewers, and search. The file list and the panel disk-space
  // line show a byte count below 10 MB and a unit from 10 MB up.
  sizeFormat: 'short',
  bottomBar: 'fnkeys',
  // On by default for new installs; saved settings keep whatever the user chose.
  showCommandLine: true,
  confirmDelete: true,
  confirmOverwrite: true,
  theme: 'dark',
  colorOverrides: {},
  shell: '',
  commandTarget: 'terminal',
  terminal: '',
  cmdlineOutputHeight: 220,
  autoCheckForUpdates: true,
  autoDownloadUpdates: true,
  firstRunHintShown: false
}

interface SettingsState extends Settings {
  updateSettings: (partial: Partial<Settings>) => void
  resetSettings: () => void
  setColorOverride: (key: ColorOverrideKey, value: string | null) => void
  resetColorOverrides: () => void
}

/**
 * Shared sizeFormat selectors (F-14). Dialogs, viewers, and search use these.
 * The file list and the panel disk-space line always use compact units.
 */
export function useSizeFormat(): SizeFormat {
  return useSettingsStore((s) => s.sizeFormat)
}

export function getSizeFormat(): SizeFormat {
  return useSettingsStore.getState().sizeFormat
}

/**
 * Apply the full color override set to the document. Any variable in
 * COLOR_OVERRIDE_KEYS that isn't in `overrides` gets removed so the theme
 * sheet takes over again — this lets a "reset" actually revert.
 */
function applyColorOverrides(overrides: ColorOverrides): void {
  const root = document.documentElement
  for (const key of COLOR_OVERRIDE_KEYS) {
    const value = overrides[key]
    if (value) root.style.setProperty(key, value)
    else root.style.removeProperty(key)
  }
}

/** Sane bounds for the list typography — a 0px font makes the list vanish. */
export const FONT_SIZE_RANGE = { min: 9, max: 24 } as const
export const ROW_HEIGHT_RANGE = { min: 16, max: 48 } as const

/** Clamp to [min, max]; anything that is not a positive finite number becomes `fallback`. */
export function clampSetting(
  value: unknown,
  range: { min: number; max: number },
  fallback: number
): number {
  const n = typeof value === 'number' ? value : Number.NaN
  // Zero or negative is never a size someone chose (it is what a cleared
  // field used to store): treat it like a missing value.
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(range.max, Math.max(range.min, Math.round(n)))
}

/**
 * Whatever reaches the store (UI, disk, migration) leaves with usable list
 * typography and a bottom-bar mode that still exists ('status' was a
 * duplicate of 'none' and is folded into it).
 */
export function sanitizeSettings<T extends Partial<Settings>>(s: T): T {
  const out = { ...s }
  if ('fontSize' in out) {
    out.fontSize = clampSetting(out.fontSize, FONT_SIZE_RANGE, DEFAULT_SETTINGS.fontSize)
  }
  if ('rowHeight' in out) {
    out.rowHeight = clampSetting(out.rowHeight, ROW_HEIGHT_RANGE, DEFAULT_SETTINGS.rowHeight)
  }
  if ('bottomBar' in out && out.bottomBar !== 'fnkeys') out.bottomBar = 'none'
  return out
}

/**
 * localStorage copy of the settings that change how the first frame looks.
 * The real settings arrive over async IPC after the window has painted; this
 * copy is applied synchronously when this module loads (before React renders),
 * so the list never paints in one font / theme and then flips to another.
 */
export const DISPLAY_CACHE_KEY = 'sc-display-settings'
type DisplayCache = Pick<Settings, 'fontFamily' | 'fontSize' | 'rowHeight' | 'theme'>

function writeDisplayCache(s: Settings): void {
  try {
    const cache: DisplayCache = {
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      rowHeight: s.rowHeight,
      theme: s.theme
    }
    localStorage.setItem(DISPLAY_CACHE_KEY, JSON.stringify(cache))
  } catch {
    /* storage unavailable: the CSS defaults still match DEFAULT_SETTINGS */
  }
}

/** Apply the cached display settings now (module load, before first paint). */
export function applyCachedDisplaySettings(): void {
  try {
    const raw = localStorage.getItem(DISPLAY_CACHE_KEY)
    if (!raw) return
    const c = JSON.parse(raw) as Partial<DisplayCache>
    const root = document.documentElement
    if (typeof c.fontFamily === 'string' && c.fontFamily) root.style.setProperty('--font-family', c.fontFamily)
    if (typeof c.fontSize === 'number') {
      root.style.setProperty('--font-size', `${clampSetting(c.fontSize, FONT_SIZE_RANGE, DEFAULT_SETTINGS.fontSize)}px`)
    }
    if (typeof c.rowHeight === 'number') {
      root.style.setProperty('--row-height', `${clampSetting(c.rowHeight, ROW_HEIGHT_RANGE, DEFAULT_SETTINGS.rowHeight)}px`)
    }
    if (typeof c.theme === 'string' && c.theme) root.setAttribute('data-theme', c.theme)
  } catch {
    /* corrupt or unavailable cache: keep the CSS defaults */
  }
}

function applyDisplaySettings(s: Settings): void {
  const root = document.documentElement
  root.style.setProperty('--font-size', `${s.fontSize}px`)
  root.style.setProperty('--row-height', `${s.rowHeight}px`)
  root.style.setProperty('--font-family', s.fontFamily)
  root.setAttribute('data-theme', s.theme)
  applyColorOverrides(s.colorOverrides)
  writeDisplayCache(s)
}

if (typeof document !== 'undefined') applyCachedDisplaySettings()

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_SETTINGS,

  updateSettings: (rawPartial) =>
    set((state) => {
      const partial = sanitizeSettings(rawPartial)
      const newSettings = { ...state, ...partial }
      const { updateSettings: _, resetSettings: __, setColorOverride: ___, resetColorOverrides: ____, ...toSave } = newSettings
      window.api.store.set('settings', toSave)
      applyDisplaySettings(newSettings)
      return partial
    }),

  resetSettings: () =>
    set(() => {
      window.api.store.set('settings', DEFAULT_SETTINGS)
      applyDisplaySettings(DEFAULT_SETTINGS)
      return { ...DEFAULT_SETTINGS }
    }),

  setColorOverride: (key, value) => {
    const current = get().colorOverrides
    const next: ColorOverrides = { ...current }
    if (value) next[key] = value
    else delete next[key]
    get().updateSettings({ colorOverrides: next })
  },

  resetColorOverrides: () => get().updateSettings({ colorOverrides: {} })
}))

/**
 * Shell values that used to be the hard-coded defaults. Saved settings store
 * every field, so these would otherwise pin old installs to /bin/bash or
 * Windows PowerShell; they mean "auto" now.
 */
const LEGACY_DEFAULT_SHELLS = new Set(['/bin/bash', 'powershell'])

export function migrateSettings(saved: Partial<Settings>): Partial<Settings> {
  if (typeof saved.shell === 'string' && LEGACY_DEFAULT_SHELLS.has(saved.shell.trim())) {
    return { ...saved, shell: '' }
  }
  return saved
}

/** Called once on app startup. Loads from disk; migrates localStorage data if no disk file yet. */
export async function loadSettings(): Promise<void> {
  const rawDisk = await window.api.store.get('settings') as Partial<Settings> | null
  const diskData = rawDisk && typeof rawDisk === 'object' ? migrateSettings(rawDisk) : null
  if (diskData && typeof diskData === 'object') {
    const merged = sanitizeSettings({ ...DEFAULT_SETTINGS, ...diskData, colorOverrides: { ...DEFAULT_SETTINGS.colorOverrides, ...diskData.colorOverrides } })
    useSettingsStore.setState(merged)
    applyDisplaySettings(merged)
    return
  }
  // One-time migration from localStorage
  try {
    const lsRaw = localStorage.getItem('flemanager-settings')
    if (lsRaw) {
      const parsed = migrateSettings(JSON.parse(lsRaw) as Partial<Settings>)
      const merged = sanitizeSettings({ ...DEFAULT_SETTINGS, ...parsed, colorOverrides: { ...DEFAULT_SETTINGS.colorOverrides, ...parsed.colorOverrides } })
      useSettingsStore.setState(merged)
      applyDisplaySettings(merged)
      await window.api.store.set('settings', merged)
      localStorage.removeItem('flemanager-settings')
    }
  } catch { /* ignore */ }
}
