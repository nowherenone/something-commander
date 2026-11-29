/**
 * UX walkthrough, file-operations lane — Multi-Rename tool.
 *  - Name collisions (with an existing file, or between two new names) were
 *    carried out and destroyed files; they are now flagged in the preview and
 *    block the whole batch.
 *  - Enter did nothing; Esc stopped working once a number field had focus.
 *  - "Rename 1 files".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react'
import React from 'react'
import {
  MultiRename,
  computeRenamePreviews,
  type RenameRules
} from '../renderer/src/components/dialogs/MultiRename'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import type { Entry } from '@shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))

const api = (window as unknown as { api: { plugins: { executeOperation: ReturnType<typeof vi.fn> } } }).api

function entry(name: string, isContainer = false): Entry {
  return {
    id: `/tmp/${name}`,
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

const rules = (over: Partial<RenameRules>): RenameRules => ({
  searchPattern: '',
  replacePattern: '',
  useRegex: false,
  counter: 1,
  counterPad: 1,
  caseMode: 'none',
  ...over
})

describe('computeRenamePreviews', () => {
  it('flags a new name that an existing file already has', () => {
    const rows = computeRenamePreviews(
      [entry('img1.jpg')],
      rules({ searchPattern: 'img1', replacePattern: 'img2' }),
      ['img1.jpg', 'img2.jpg', 'note.txt']
    )
    expect(rows[0].newName).toBe('img2.jpg')
    expect(rows[0].problem).toMatch(/already exists/)
  })

  it('flags two rows that end up with the same name', () => {
    const rows = computeRenamePreviews(
      [entry('img1.jpg'), entry('img2.jpg'), entry('img3.jpg')],
      rules({ searchPattern: '\\d', replacePattern: '', useRegex: true }),
      ['img1.jpg', 'img2.jpg', 'img3.jpg']
    )
    expect(rows.map((r) => r.newName)).toEqual(['img.jpg', 'img.jpg', 'img.jpg'])
    expect(rows.every((r) => !!r.problem)).toBe(true)
  })

  it('flags a new name equal to an unchanged row in the same list', () => {
    const rows = computeRenamePreviews(
      [entry('a.txt'), entry('b.txt')],
      rules({ searchPattern: 'a', replacePattern: 'b' })
    )
    expect(rows[0].problem).toBeTruthy()
    expect(rows[1].problem).toBeNull()
  })

  it('refuses separators and empty names', () => {
    const slash = computeRenamePreviews([entry('note.txt')], rules({ searchPattern: 'note', replacePattern: 'dd/moved' }))
    expect(slash[0].problem).toMatch(/cannot contain/)
    const empty = computeRenamePreviews([entry('note')], rules({ searchPattern: 'note', replacePattern: '' }))
    expect(empty[0].problem).toBeTruthy()
  })

  it('lets clean renames through, including a case-only change', () => {
    const rows = computeRenamePreviews(
      [entry('img1.jpg'), entry('img2.jpg')],
      rules({ searchPattern: 'img', replacePattern: 'photo' }),
      ['img1.jpg', 'img2.jpg', 'other.txt']
    )
    expect(rows.map((r) => r.problem)).toEqual([null, null])
    const upper = computeRenamePreviews([entry('a.txt')], rules({ caseMode: 'upper' }), ['a.txt'])
    expect(upper[0]).toMatchObject({ newName: 'A.TXT', problem: null })
  })

  it('advances the counter only for files that use it', () => {
    const rows = computeRenamePreviews(
      [entry('dd', true), entry('img1.jpg'), entry('img2.jpg')],
      rules({ searchPattern: 'img', replacePattern: 'p[C]_' })
    )
    expect(rows.map((r) => r.newName)).toEqual(['dd', 'p1_1.jpg', 'p2_2.jpg'])
  })
})

describe('MultiRename dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useOverlayStore.getState().clear()
    api.plugins.executeOperation.mockResolvedValue({ success: true })
  })
  afterEach(cleanup)

  const open = (entries: Entry[], siblingNames: string[], handlers: { onClose?: () => void; onDone?: () => void } = {}) =>
    render(
      React.createElement(MultiRename, {
        entries,
        siblingNames,
        pluginId: 'local-filesystem',
        onClose: handlers.onClose ?? vi.fn(),
        onDone: handlers.onDone ?? vi.fn()
      })
    )

  const type = (ui: ReturnType<typeof open>, search: string, replace: string): void => {
    fireEvent.change(ui.getByPlaceholderText('Text to find'), { target: { value: search } })
    fireEvent.change(ui.getByPlaceholderText('Replacement ([C] = counter)'), { target: { value: replace } })
  }

  it('marks the conflict, disables Rename, and renames nothing — even on Enter', async () => {
    const ui = open([entry('img1.jpg')], ['img1.jpg', 'img2.jpg'])
    type(ui, 'img1', 'img2')

    expect(ui.container.ownerDocument.querySelector('[data-testid="rename-conflict"]')?.textContent).toMatch(/already exists/)
    const apply = ui.getByTestId('rename-apply') as HTMLButtonElement
    expect(apply.disabled).toBe(true)
    expect(ui.getByTestId('rename-summary').textContent).toMatch(/1 name conflict/)

    fireEvent.click(apply)
    fireEvent.keyDown(ui.getByPlaceholderText('Text to find'), { key: 'Enter' })
    await Promise.resolve()
    expect(api.plugins.executeOperation).not.toHaveBeenCalled()
  })

  it('says "Rename 1 file" and Enter in a text field applies', async () => {
    const onDone = vi.fn()
    const ui = open([entry('img1.jpg')], ['img1.jpg', 'note.txt'], { onDone })
    type(ui, 'img', 'photo')
    expect(ui.getByTestId('rename-apply').textContent).toBe('Rename 1 file')

    fireEvent.keyDown(ui.getByPlaceholderText('Replacement ([C] = counter)'), { key: 'Enter' })
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.plugins.executeOperation).toHaveBeenCalledWith(
      'local-filesystem',
      expect.objectContaining({ op: 'rename', newName: 'photo1.jpg' })
    )
  })

  it('Esc closes from any field, also the number inputs and with nothing focused', () => {
    const onClose = vi.fn()
    const ui = open([entry('a.txt')], ['a.txt'], { onClose })
    const number = ui.container.ownerDocument.querySelector('input[type="number"]') as HTMLInputElement
    number.focus()
    fireEvent.keyDown(number, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('is a real modal: aria-modal, registered overlay, Tab stays inside', () => {
    const ui = open([entry('a.txt')], ['a.txt'])
    const dialog = ui.container.ownerDocument.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement
    expect(dialog).toBeTruthy()
    expect(useOverlayStore.getState().overlays.some((o) => o.id === 'multi-rename')).toBe(true)

    const outside = document.createElement('button')
    document.body.appendChild(outside)
    for (let i = 0; i < 12; i++) {
      fireEvent.keyDown(document.activeElement || document.body, { key: 'Tab' })
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    outside.remove()
  })

  it('shows a plugin refusal ({success:false}) instead of reporting success', async () => {
    const onDone = vi.fn()
    api.plugins.executeOperation.mockResolvedValue({
      success: false,
      errors: [{ entryId: '', message: "Error: EEXIST: an entry with this name already exists, rename 'x.txt'" }]
    })
    const ui = open([entry('a.txt')], ['a.txt'], { onDone })
    type(ui, 'a', 'x')
    fireEvent.click(ui.getByTestId('rename-apply'))
    await waitFor(() => expect(ui.getByTestId('rename-failures')).toBeTruthy())
    expect(onDone).not.toHaveBeenCalled()
  })
})
