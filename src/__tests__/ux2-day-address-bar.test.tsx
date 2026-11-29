/**
 * UX day-2 walkthrough — the path bar:
 *  - On a narrow panel the CURRENT folder was cut to "proj…" while the
 *    parents kept their full width; the current segment must stay whole and
 *    the parents give up their width first.
 *  - Inside an archive the bar showed only "p.zip > sub": the folder holding
 *    the archive was gone, so there was no way to click back to it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import React from 'react'
import { FilePanel } from '../renderer/src/components/panels/FilePanel'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { dir, file, resetPanel, tabOf } from './helpers/ux-nav'
import type { Entry } from '../shared/types'

/** Every declaration block for `selector` (the file has duplicate blocks), merged in order. */
function effectiveRule(css: string, selector: string): Record<string, string> {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'g')
  const out: Record<string, string> = {}
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(re)) {
    for (const decl of m[1].split(';')) {
      const [k, ...v] = decl.split(':')
      if (k && v.length) out[k.trim()] = v.join(':').trim()
    }
  }
  return out
}

describe('path bar CSS: the current folder never shrinks', () => {
  const css = readFileSync(resolve(__dirname, '../renderer/src/styles/panels.module.css'), 'utf8')

  it('the current segment keeps its width', () => {
    const cur = effectiveRule(css, '.addressSegmentCurrent')
    expect(cur['flex-shrink']).toBe('0')
  })

  it('parent segments may shrink to nothing and ellipsize', () => {
    const seg = effectiveRule(css, '.addressSegment')
    expect(seg['min-width']).toBe('0')
    expect(seg['overflow']).toBe('hidden')
    expect(seg['text-overflow']).toBe('ellipsis')
    expect(seg['flex'] ?? seg['flex-shrink']).toMatch(/^0 1|^1$/)
  })

  it('the immediate parent shrinks last; separators never shrink', () => {
    const parent = effectiveRule(css, '.addressSegment:nth-last-child(3)')
    expect(Number(parent['flex-shrink'])).toBeLessThan(1)
    expect(effectiveRule(css, '.addressSep')['flex-shrink']).toBe('0')
  })
})

const api = window.api as unknown as {
  plugins: Record<'readDirectory' | 'resolveLocation' | 'statEntry' | 'exists', ReturnType<typeof vi.fn>>
  store: { get: ReturnType<typeof vi.fn> }
  util: { getHomeDir: ReturnType<typeof vi.fn> }
}

const DISK: Record<string, Entry[]> = {
  '/w': [dir('/w/proj')],
  '/w/proj': [file('/w/proj/p.zip'), file('/w/proj/readme')]
}
const ARCHIVE: Record<string, Entry[]> = {
  '/w/proj/p.zip::': [dir('/w/proj/p.zip::sub/', { name: 'sub' })],
  '/w/proj/p.zip::sub/': [file('/w/proj/p.zip::sub/in.txt', { name: 'in.txt' })]
}

beforeEach(() => {
  vi.clearAllMocks()
  resetPanel('left')
  resetPanel('right')
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
  api.util.getHomeDir.mockResolvedValue('/home/test')
  api.plugins.exists.mockResolvedValue(true)
  api.plugins.readDirectory.mockImplementation(async (pluginId: string, loc: string | null) => {
    const listing = loc === null ? [] : pluginId === 'archive' ? ARCHIVE[loc] : DISK[loc]
    if (!listing) throw new Error(`ENOENT ${loc}`)
    return { entries: listing, location: loc ?? 'Filesystems', parentId: null, extraColumns: [] }
  })
  api.store.get.mockImplementation(async (key: string) =>
    key === 'layout'
      ? {
          splitRatio: 0.5, leftViewMode: 'brief', rightViewMode: 'brief',
          panels: {
            left: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w/proj', cursorIndex: 0, sortField: 'name', sortDirection: 'asc' }] },
            right: { activeTabIndex: 0, tabs: [{ pluginId: 'local-filesystem', locationId: '/w', cursorIndex: 0, sortField: 'name', sortDirection: 'asc' }] }
          }
        }
      : null
  )
})
afterEach(cleanup)

async function openArchive(): Promise<HTMLElement> {
  const ui = render(<FilePanel panelId="left" />)
  await vi.waitFor(() => expect(tabOf('left').locationId).toBe('/w/proj'))
  await act(async () => {
    await usePanelStore.getState().navigateWithPlugin('left', 'archive', '/w/proj/p.zip::sub/')
  })
  await vi.waitFor(() => expect(tabOf('left').pluginId).toBe('archive'))
  return ui.container
}

const segmentTexts = (root: HTMLElement): string[] =>
  [...(root.querySelector('[aria-current="location"]')?.parentElement?.children ?? [])].map(
    (el) => el.textContent ?? ''
  )

describe('inside an archive the path bar shows where the archive lives', () => {
  it('the folders holding the archive come before the archive segments', async () => {
    const root = await openArchive()
    const texts = segmentTexts(root).join('')
    expect(texts).toMatch(/w.*proj.*p\.zip.*sub/)
    expect(screen.getByText('sub').getAttribute('aria-current')).toBe('location')
  })

  it('clicking a folder segment leaves the archive for that folder', async () => {
    const root = await openArchive()
    const proj = [...root.querySelectorAll('span')].find((s) => s.textContent === 'proj')!
    expect(proj).toBeTruthy()
    await act(async () => {
      fireEvent.click(proj)
      await new Promise((r) => setTimeout(r, 20))
    })
    await vi.waitFor(() => expect(tabOf('left')).toMatchObject({ pluginId: 'local-filesystem', locationId: '/w/proj' }))
  })

  it('clicking an archive segment stays inside the archive', async () => {
    const root = await openArchive()
    const zip = [...root.querySelectorAll('span')].find((s) => /p\.zip/.test(s.textContent ?? '') && s.children.length === 0)!
    expect(zip).toBeTruthy()
    await act(async () => {
      fireEvent.click(zip)
      await new Promise((r) => setTimeout(r, 20))
    })
    await vi.waitFor(() => expect(tabOf('left')).toMatchObject({ pluginId: 'archive', locationId: '/w/proj/p.zip::' }))
  })
})
