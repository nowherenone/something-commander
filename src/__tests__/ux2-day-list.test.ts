/**
 * UX day-2 walkthrough — the file list:
 *  - Ctrl+F6 sorted smallest first on the first press (TC: largest first;
 *    Ctrl+F5 newest first). Header clicks share the rule.
 *  - Num * selected every FOLDER too (TC inverts files only).
 *  - The Ext column cut six-character extensions ("db-shm" → "db-s…").
 *  - The list painted in sans-serif and flipped to monospace ~1.5 s after the
 *    first launch (CSS default ≠ settings default; settings load over IPC).
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { nextSortConfig, defaultSortDirection } from '../renderer/src/utils/sort'
import { panelCommands } from '../renderer/src/commands/panel-commands'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import {
  useSettingsStore,
  applyCachedDisplaySettings,
  DISPLAY_CACHE_KEY
} from '../renderer/src/stores/settings-store'
import { dir, file, resetPanel, setTab, tabOf } from './helpers/ux-nav'

const STYLES = resolve(__dirname, '../renderer/src/styles')
const css = (f: string): string => readFileSync(resolve(STYLES, f), 'utf8')

describe('sort direction on first pick (TC)', () => {
  it('size and date start descending, name and extension ascending', () => {
    expect(defaultSortDirection('size')).toBe('desc')
    expect(defaultSortDirection('modifiedAt')).toBe('desc')
    expect(defaultSortDirection('name')).toBe('asc')
    expect(defaultSortDirection('extension')).toBe('asc')
  })

  it('a repeat flips the current column', () => {
    const name = { field: 'name', direction: 'asc' } as const
    expect(nextSortConfig(name, 'size')).toEqual({ field: 'size', direction: 'desc' })
    expect(nextSortConfig({ field: 'size', direction: 'desc' }, 'size')).toEqual({ field: 'size', direction: 'asc' })
    expect(nextSortConfig(name, 'name')).toEqual({ field: 'name', direction: 'desc' })
  })

  beforeEach(() => {
    resetPanel('left')
    useAppStore.setState({ activePanel: 'left' })
  })

  it('Ctrl+F6 puts the largest file first; Ctrl+F5 the newest', () => {
    setTab('left', {
      locationId: '/d',
      entries: [file('/d/small', { size: 1, modifiedAt: 300 }), file('/d/big', { size: 900, modifiedAt: 100 })]
    })
    panelCommands.sortBySize()
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['big', 'small'])
    panelCommands.sortByDate()
    expect(tabOf('left').entries.map((e) => e.name)).toEqual(['small', 'big'])
  })
})

describe('invert selection (Num * / Ctrl+I) inverts files only', () => {
  beforeEach(() => resetPanel('left'))

  it('folders keep their selection; files flip', () => {
    const d1 = dir('/w/d1')
    const d2 = dir('/w/d2')
    const a = file('/w/a')
    const b = file('/w/b')
    setTab('left', { locationId: '/w', entries: [d1, d2, a, b], selectedEntryIds: new Set([d2.id, a.id]) })
    usePanelStore.getState().invertSelection('left')
    expect([...tabOf('left').selectedEntryIds].sort()).toEqual([d2.id, b.id].sort())
  })
})

describe('Ext column fits six characters', () => {
  it('is at least 6ch wide (plus padding)', () => {
    const rule = /\.colExt\s*\{([^}]*)\}/.exec(css('file-list.module.css'))?.[1] ?? ''
    const ch = Number(/width:\s*calc\((\d+(?:\.\d+)?)ch/.exec(rule)?.[1])
    expect(ch).toBeGreaterThanOrEqual(6)
  })
})

describe('the list paints in its final font from the first frame', () => {
  it('the CSS --font-family default is the settings default', () => {
    const fromCss = /--font-family:\s*([^;]+);/.exec(css('variables.css'))?.[1].replace(/\s+/g, ' ').trim()
    const fromSettings = useSettingsStore.getState().fontFamily
    const norm = (s: string): string => s.replace(/["']/g, '').replace(/\s*,\s*/g, ',').trim()
    expect(norm(fromCss ?? '')).toBe(norm(fromSettings))
  })

  it('applying settings caches the display part; the cache is applied synchronously', () => {
    useSettingsStore.getState().updateSettings({ fontFamily: 'Fancy Mono, monospace', theme: 'light' })
    const cached = JSON.parse(localStorage.getItem(DISPLAY_CACHE_KEY) || '{}')
    expect(cached).toMatchObject({ fontFamily: 'Fancy Mono, monospace', theme: 'light' })

    document.documentElement.style.removeProperty('--font-family')
    document.documentElement.removeAttribute('data-theme')
    applyCachedDisplaySettings()
    expect(document.documentElement.style.getPropertyValue('--font-family')).toBe('Fancy Mono, monospace')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    useSettingsStore.getState().resetSettings()
  })

  it('a corrupt cache is ignored', () => {
    localStorage.setItem(DISPLAY_CACHE_KEY, '{not json')
    expect(() => applyCachedDisplaySettings()).not.toThrow()
  })
})
