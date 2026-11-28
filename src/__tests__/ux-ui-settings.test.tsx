/**
 * UX walkthrough regressions for Settings: unclamped typography, Reset
 * Defaults, the duplicate bottom-bar option, color swatches, update badge.
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { SettingsDialog, NumberSetting } from '../renderer/src/components/dialogs/SettingsDialog'
import {
  useSettingsStore,
  clampSetting,
  sanitizeSettings,
  loadSettings,
  FONT_SIZE_RANGE,
  ROW_HEIGHT_RANGE
} from '../renderer/src/stores/settings-store'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useUpdateStore, updateBadgeVisible } from '../renderer/src/stores/update-store'
import { computedColorToHex } from '../renderer/src/utils/resolve-color'

beforeEach(() => {
  useSettingsStore.getState().resetSettings()
})

describe('list typography bounds', () => {
  it('clamps to the range and rejects non-numbers', () => {
    expect(clampSetting(1, FONT_SIZE_RANGE, 13)).toBe(FONT_SIZE_RANGE.min)
    expect(clampSetting(0, FONT_SIZE_RANGE, 13)).toBe(13)
    expect(clampSetting(99, FONT_SIZE_RANGE, 13)).toBe(FONT_SIZE_RANGE.max)
    expect(clampSetting(Number.NaN, FONT_SIZE_RANGE, 13)).toBe(13)
    expect(clampSetting('16', FONT_SIZE_RANGE, 13)).toBe(13)
    expect(clampSetting(500, ROW_HEIGHT_RANGE, 24)).toBe(ROW_HEIGHT_RANGE.max)
    expect(clampSetting(2, ROW_HEIGHT_RANGE, 24)).toBe(ROW_HEIGHT_RANGE.min)
  })

  it('the store never holds an unusable size, whoever writes it', () => {
    useSettingsStore.getState().updateSettings({ fontSize: 1, rowHeight: 500 })
    expect(useSettingsStore.getState().fontSize).toBe(FONT_SIZE_RANGE.min)
    expect(useSettingsStore.getState().rowHeight).toBe(ROW_HEIGHT_RANGE.max)
    expect(document.documentElement.style.getPropertyValue('--font-size')).toBe(`${FONT_SIZE_RANGE.min}px`)
  })

  it('heals a profile that already persisted a 0px font', async () => {
    ;(window.api.store.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ fontSize: 0, rowHeight: 2 })
    await loadSettings()
    expect(useSettingsStore.getState().fontSize).toBe(13)
    expect(useSettingsStore.getState().rowHeight).toBe(ROW_HEIGHT_RANGE.min)
  })

  it('folds the duplicate "status" bottom-bar mode into "none"', () => {
    expect(sanitizeSettings({ bottomBar: 'status' as const }).bottomBar).toBe('none')
    expect(sanitizeSettings({ bottomBar: 'fnkeys' as const }).bottomBar).toBe('fnkeys')
  })
})

describe('NumberSetting (draft editing)', () => {
  const setup = (value = 13): { input: HTMLInputElement; onCommit: ReturnType<typeof vi.fn> } => {
    const onCommit = vi.fn()
    render(<NumberSetting label="Font size" value={value} range={FONT_SIZE_RANGE} onCommit={onCommit} />)
    return { input: screen.getByLabelText('Font size') as HTMLInputElement, onCommit }
  }

  it('applies nothing while typing — "16" never passes through "1"', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.change(input, { target: { value: '16' } })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(16)
  })

  it('commits on Enter, clamped', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '99' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledWith(FONT_SIZE_RANGE.max)
    expect(input.value).toBe(String(FONT_SIZE_RANGE.max))
  })

  it('an empty field is discarded, not stored as 0', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onCommit).not.toHaveBeenCalled()
    expect(input.value).toBe('13')
  })

  it('Esc abandons the edit', () => {
    const { input, onCommit } = setup()
    fireEvent.change(input, { target: { value: '20' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('13')
    fireEvent.blur(input)
    expect(onCommit).not.toHaveBeenCalled()
  })
})

describe('Settings dialog', () => {
  const tab = (name: string): void => fireEvent.click(screen.getByRole('button', { name }))

  it('typing a font size in the dialog leaves the store alone until committed', () => {
    render(<SettingsDialog onClose={() => {}} />)
    tab('Appearance')
    const input = screen.getByLabelText('Font size') as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    expect(useSettingsStore.getState().fontSize).toBe(13)
    fireEvent.change(input, { target: { value: '18' } })
    expect(useSettingsStore.getState().fontSize).toBe(13)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useSettingsStore.getState().fontSize).toBe(18)
  })

  it('Reset Defaults asks first, and re-lists the panels when confirmed', () => {
    const refreshAll = vi.spyOn(usePanelStore.getState(), 'refreshAllPanels').mockResolvedValue()
    useSettingsStore.getState().updateSettings({ theme: 'light', showHiddenFiles: true })
    render(<SettingsDialog onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/ }))
    // Nothing happened yet.
    expect(useSettingsStore.getState().theme).toBe('light')
    expect(refreshAll).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useSettingsStore.getState().theme).toBe('light')

    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/ }))
    fireEvent.click(screen.getByTestId('settings-reset-confirm'))
    expect(useSettingsStore.getState().theme).toBe('dark')
    expect(useSettingsStore.getState().showHiddenFiles).toBe(false)
    expect(refreshAll).toHaveBeenCalledTimes(1)
    refreshAll.mockRestore()
  })

  it('has one function-key-bar switch instead of two identical "hidden" modes', () => {
    render(<SettingsDialog onClose={() => {}} />)
    expect(screen.queryByText(/panel status only/i)).toBeNull()
    const box = screen.getByLabelText('Show function key bar') as HTMLInputElement
    expect(box.checked).toBe(true)
    fireEvent.click(box)
    expect(useSettingsStore.getState().bottomBar).toBe('none')
    fireEvent.click(box)
    expect(useSettingsStore.getState().bottomBar).toBe('fnkeys')
  })

  it('Keyboard ▸ Reset all needs a second click', () => {
    localStorage.setItem('flemanager-keybindings', JSON.stringify([{ key: 'g', ctrl: true, action: 'mkdir' }]))
    render(<SettingsDialog onClose={() => {}} />)
    tab('Keyboard')
    const btn = screen.getByTestId('kb-reset-all')
    fireEvent.click(btn)
    expect(localStorage.getItem('flemanager-keybindings')).not.toBeNull()
    expect(btn.textContent).toMatch(/again/i)
    fireEvent.click(btn)
    expect(localStorage.getItem('flemanager-keybindings')).toBeNull()
  })
})

describe('color swatches', () => {
  it('reads Chromium’s color-mix() result instead of reporting black', () => {
    expect(computedColorToHex('color(srgb 0.82 0.9 0.98)')).toBe('#d1e6fa')
    expect(computedColorToHex('color(srgb 1 1 1 / 0.5)')).toBe('#ffffff')
    expect(computedColorToHex('rgb(0, 113, 227)')).toBe('#0071e3')
    expect(computedColorToHex('#abc')).toBe('#aabbcc')
  })
})

describe('update badge', () => {
  it('is not shown for a check that merely failed', () => {
    expect(updateBadgeVisible('error')).toBe(false)
    useUpdateStore.setState({ phase: 'checking', availableVersion: null })
    useUpdateStore.getState().setFromStatus({ type: 'error', data: 'offline' })
    expect(useUpdateStore.getState().phase).toBe('error')
    expect(updateBadgeVisible(useUpdateStore.getState().phase)).toBe(false)
  })

  it('a download failure keeps a known update on offer', () => {
    useUpdateStore.setState({ phase: 'downloading', availableVersion: '9.9.9' })
    useUpdateStore.getState().setFromStatus({ type: 'error', data: 'network' })
    expect(useUpdateStore.getState().phase).toBe('available')
    expect(updateBadgeVisible(useUpdateStore.getState().phase)).toBe(true)
  })
})
