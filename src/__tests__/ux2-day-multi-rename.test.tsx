/**
 * UX day-2 walkthrough — Multi-Rename (Ctrl+M):
 *  - Tab went Search → Regex → Replace; Enter on the Regex checkbox started
 *    the batch; the labels were not tied to their fields.
 *  - A finished batch could not be taken back. Design: the batch is kept in
 *    memory and the next Ctrl+M dialog in the same folder offers
 *    "Undo last rename (N files)", as long as every renamed file is still
 *    there and none of the old names has been taken since.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, cleanup, act } from '@testing-library/react'
import React from 'react'
import {
  MultiRename,
  renamedEntry,
  canUndoBatch,
  getLastRenameBatch,
  setLastRenameBatch
} from '../renderer/src/components/dialogs/MultiRename'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import type { Entry } from '@shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))

const api = (window as unknown as { api: { plugins: { executeOperation: ReturnType<typeof vi.fn> } } }).api

function entry(name: string, isContainer = false): Entry {
  return {
    id: `/tmp/${name}${isContainer ? '/' : ''}`,
    name,
    isContainer,
    size: 10,
    modifiedAt: 0,
    mimeType: '',
    iconHint: 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

const open = (entries: Entry[], siblingNames: string[] = entries.map((e) => e.name), onDone = vi.fn()) =>
  render(
    React.createElement(MultiRename, {
      entries,
      siblingNames,
      pluginId: 'local-filesystem',
      onClose: vi.fn(),
      onDone
    })
  )

beforeEach(() => {
  vi.clearAllMocks()
  useOverlayStore.getState().clear()
  setLastRenameBatch(null)
  api.plugins.executeOperation.mockResolvedValue({ success: true })
})
afterEach(cleanup)

const flush = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

describe('keyboard and labels', () => {
  it('Tab order: Search, Replace, then the Regex checkbox', () => {
    const ui = open([entry('a.txt')])
    const focusables = [...ui.baseElement.querySelectorAll('input, select')]
    const search = ui.getByLabelText('Search:')
    const replace = ui.getByLabelText('Replace:')
    const regex = ui.getByLabelText('Regex')
    expect(focusables.indexOf(search)).toBeLessThan(focusables.indexOf(replace))
    expect(focusables.indexOf(replace)).toBeLessThan(focusables.indexOf(regex))
    expect(focusables.indexOf(regex)).toBe(focusables.indexOf(replace) + 1)
  })

  it('every label names its field', () => {
    const ui = open([entry('a.txt')])
    expect(ui.getByLabelText('Case:').tagName).toBe('SELECT')
    expect((ui.getByLabelText('Counter start:') as HTMLInputElement).type).toBe('number')
    expect((ui.getByLabelText('Digits:') as HTMLInputElement).type).toBe('number')
  })

  it('Enter on the Regex checkbox or the case list does not rename', async () => {
    const ui = open([entry('a.txt')])
    fireEvent.change(ui.getByLabelText('Search:'), { target: { value: 'a' } })
    fireEvent.change(ui.getByLabelText('Replace:'), { target: { value: 'b' } })
    for (const el of [ui.getByLabelText('Regex'), ui.getByLabelText('Case:')]) {
      ;(el as HTMLElement).focus()
      fireEvent.keyDown(el, { key: 'Enter' })
    }
    await flush()
    expect(api.plugins.executeOperation).not.toHaveBeenCalled()
  })

  it('Enter in a text or number field renames', async () => {
    const ui = open([entry('a.txt')])
    fireEvent.change(ui.getByLabelText('Search:'), { target: { value: 'a' } })
    fireEvent.change(ui.getByLabelText('Replace:'), { target: { value: 'b' } })
    const digits = ui.getByLabelText('Digits:') as HTMLInputElement
    digits.focus()
    fireEvent.keyDown(digits, { key: 'Enter' })
    await flush()
    expect(api.plugins.executeOperation).toHaveBeenCalledWith('local-filesystem', expect.objectContaining({ op: 'rename', newName: 'b.txt' }))
  })
})

describe('undo the last batch', () => {
  it('renamedEntry keeps the folder and the trailing slash', () => {
    expect(renamedEntry(entry('a.txt'), 'b.txt')).toMatchObject({ id: '/tmp/b.txt', name: 'b.txt' })
    expect(renamedEntry(entry('d', true), 'e')).toMatchObject({ id: '/tmp/e/', name: 'e' })
    expect(renamedEntry({ ...entry('a'), id: '/x/odd' }, 'b')).toBeNull()
  })

  it('canUndoBatch: same plugin, renamed files present, old names free', () => {
    const batch = { pluginId: 'local-filesystem', items: [{ entry: entry('b.txt'), previousName: 'a.txt' }] }
    expect(canUndoBatch(batch, 'local-filesystem', ['b.txt', 'c'])).toBe(true)
    expect(canUndoBatch(batch, 'archive', ['b.txt'])).toBe(false)
    expect(canUndoBatch(batch, 'local-filesystem', ['c'])).toBe(false) // gone
    expect(canUndoBatch(batch, 'local-filesystem', ['b.txt', 'a.txt'])).toBe(false) // old name taken
    expect(canUndoBatch(null, 'local-filesystem', ['b.txt'])).toBe(false)
  })

  it('a successful batch is remembered and the next dialog puts it back', async () => {
    const onDone = vi.fn()
    const ui = open([entry('a1.txt'), entry('a2.txt')], undefined, onDone)
    fireEvent.change(ui.getByLabelText('Search:'), { target: { value: 'a' } })
    fireEvent.change(ui.getByLabelText('Replace:'), { target: { value: 'z' } })
    await act(async () => {
      fireEvent.click(ui.getByTestId('rename-apply'))
    })
    await flush()
    expect(onDone).toHaveBeenCalled()
    expect(getLastRenameBatch()?.items.map((i) => [i.entry.name, i.previousName])).toEqual([
      ['z1.txt', 'a1.txt'],
      ['z2.txt', 'a2.txt']
    ])
    cleanup()
    api.plugins.executeOperation.mockClear()

    // Ctrl+M again in the same folder (now holding the new names).
    const again = open([entry('z1.txt')], ['z1.txt', 'z2.txt'])
    const undo = again.getByTestId('rename-undo')
    expect(undo.textContent).toMatch(/2 files/)
    await act(async () => {
      fireEvent.click(undo)
    })
    await flush()
    expect(api.plugins.executeOperation.mock.calls.map((c) => [c[1].entry.id, c[1].newName])).toEqual([
      ['/tmp/z1.txt', 'a1.txt'],
      ['/tmp/z2.txt', 'a2.txt']
    ])
    expect(getLastRenameBatch()).toBeNull()
  })

  it('no undo offer in another folder', () => {
    setLastRenameBatch({ pluginId: 'local-filesystem', items: [{ entry: entry('b.txt'), previousName: 'a.txt' }] })
    const ui = open([entry('other.txt')])
    expect(ui.queryByTestId('rename-undo')).toBeNull()
  })
})
