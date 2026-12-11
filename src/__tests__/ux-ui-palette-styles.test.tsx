/**
 * UX walkthrough regressions: command palette paging / path truncation, and
 * the CSS contracts that jsdom cannot lay out (menu clipping, toast docking,
 * selected+cursor row styling, windowed zebra).
 */
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, it, expect, beforeEach } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { CommandPalette } from '../renderer/src/components/dialogs/CommandPalette'
import { registerCommands, _resetCommandRegistry } from '../renderer/src/commands/registry'
import { COMMANDS } from '../renderer/src/commands/catalog'
import { usePanelStore } from '../renderer/src/stores/panel-store'

const css = (name: string): string =>
  readFileSync(join(__dirname, '..', 'renderer', 'src', 'styles', name), 'utf8')

const rule = (sheet: string, selector: string): string => {
  const at = sheet.indexOf(selector + ' {')
  if (at < 0) return ''
  return sheet.slice(at, sheet.indexOf('}', at))
}

describe('command palette keys', () => {
  beforeEach(() => {
    _resetCommandRegistry()
    registerCommands(Object.fromEntries(COMMANDS.map((c) => [c.id, () => {}])))
  })

  const selected = (): number =>
    screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true')

  it('PageDown / PageUp / End / Home move the selection', () => {
    render(<CommandPalette onClose={() => {}} />)
    const input = screen.getByRole('combobox')
    const count = screen.getAllByRole('option').length
    expect(count).toBeGreaterThan(20)
    expect(selected()).toBe(0)
    fireEvent.keyDown(input, { key: 'PageDown' })
    expect(selected()).toBe(8)
    fireEvent.keyDown(input, { key: 'PageUp' })
    expect(selected()).toBe(0)
    fireEvent.keyDown(input, { key: 'PageUp' }) // clamps, no wrap
    expect(selected()).toBe(0)
    fireEvent.keyDown(input, { key: 'End' })
    expect(selected()).toBe(count - 1)
    fireEvent.keyDown(input, { key: 'PageDown' })
    expect(selected()).toBe(count - 1)
    fireEvent.keyDown(input, { key: 'Home' })
    expect(selected()).toBe(0)
  })

  it('Shift+Home/End stay with the text field', () => {
    render(<CommandPalette onClose={() => {}} />)
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'End', shiftKey: true })
    expect(selected()).toBe(0)
  })

  it('recent folders are marked for head-truncation and keep the full path as a tooltip', () => {
    const long = '/tmp/some/very/long/prefix/that/is/the/same/everywhere/left'
    usePanelStore.setState((s) => ({
      left: {
        ...s.left,
        tabs: s.left.tabs.map((t) => ({
          ...t,
          history: [{ pluginId: 'local-filesystem', locationId: long }]
        }))
      }
    }) as never)
    render(<CommandPalette onClose={() => {}} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'everywhere' } })
    const row = screen.getAllByRole('option').find((o) => o.textContent?.includes(long))!
    const bdi = row.querySelector('bdi')!
    expect(bdi.textContent).toBe(long)
    expect(bdi.parentElement!.getAttribute('title')).toBe(long)
    const path = rule(css('palette.module.css'), '.path')
    expect(path).toMatch(/direction:\s*rtl/)
    expect(path).toMatch(/text-align:\s*left/)
  })
})

describe('style contracts', () => {
  it('menu dropdowns are capped to the window and scroll', () => {
    const r = rule(css('menubar.module.css'), '.menuDropdown')
    expect(r).toMatch(/max-height:\s*calc\(100vh/)
    expect(r).toMatch(/overflow-y:\s*auto/)
  })

  it('toasts leave the dialog button corner while a dialog is open', () => {
    const sheet = css('toast.module.css')
    const r = rule(sheet, ":global(body:has([aria-modal='true'])) .container")
    expect(r).toMatch(/right:\s*auto/)
    expect(r).toMatch(/left:/)
    expect(rule(sheet, ':global(body:has([data-command-line])) .container')).toMatch(/--commandline-height/)
  })

  it('selected rows carry no leading edge bar (the user asked for it gone)', () => {
    const sheet = css('file-list.module.css')
    expect(sheet).not.toMatch(/inset\s+\d+px\s+0\s+0\s+var\(--mark-selected\)/)
  })

  it('zebra striping is by listing index, not DOM position (rows are windowed)', () => {
    const sheet = css('file-list.module.css')
    expect(sheet).not.toMatch(/\.entryRow:nth-child/)
    expect(sheet).toMatch(/\.entryRow\.striped/)
  })

  it('a selected row under the cursor carries the selection mark in every theme', () => {
    const sheet = css('file-list.module.css')
    expect(rule(sheet, '.entryRow.cursor.selected')).toMatch(/--bg-cursor-selected/)
    expect(rule(sheet, '.entryRow.cursor.selected .fileName')).toMatch(/--mark-selected-text/)
    const vars = css('variables.css')
    // Base (dark) + light + monokai + classic each define both tokens.
    expect(vars.match(/--mark-selected:/g)?.length).toBe(4)
    expect(vars.match(/--mark-selected-text:/g)?.length).toBe(4)
  })

  it('the Keyboard tab list shrinks with the window (single scrollbar)', () => {
    expect(rule(css('palette.module.css'), '.kbScroll')).toMatch(/85vh/)
  })
})
