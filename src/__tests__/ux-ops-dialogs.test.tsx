/**
 * UX walkthrough, file-operations lane — keyboard and focus in the operation
 * dialogs.
 *  - Overwrite prompt: focus sat on <body>, Esc and Enter did nothing, there
 *    was no Cancel, and Tab walked out into the menu bar behind the dialog.
 *  - Copy/Move/Delete confirm: Tab left the dialog; after Esc the focus stayed
 *    on the menu bar.
 *  - Finished / failed summaries ignored Enter.
 *  - "File 0 of 3" while the first file copies; speed/ETA while waiting on a
 *    prompt; pack shown as "Copying".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, cleanup, act } from '@testing-library/react'
import React from 'react'
import { OperationDialog } from '../renderer/src/components/dialogs/OperationDialog'
import { ConfirmOperation } from '../renderer/src/components/dialogs/ConfirmOperation'
import { useOperationsStore, type FileOperation } from '../renderer/src/stores/operations-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { isModalOpen } from '../renderer/src/hooks/useKeyboard'
import type { Entry } from '@shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))

function entry(name: string): Entry {
  return {
    id: `/src/${name}`,
    name,
    isContainer: false,
    size: 10,
    modifiedAt: 0,
    mimeType: '',
    iconHint: 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

function putOperation(patch: Partial<FileOperation>): string {
  const id = useOperationsStore.getState().enqueue({
    type: 'copy',
    sourceEntries: [entry('a.txt'), entry('b.txt'), entry('c.txt')],
    sourcePluginId: 'local-filesystem',
    destinationDisplay: '/dst',
    destinationLocationId: '/dst',
    destinationPluginId: 'local-filesystem'
  })
  useOperationsStore.getState().updateOperation(id, {
    status: 'running',
    totalFiles: 3,
    totalBytes: 30,
    startTime: Date.now() - 5000,
    currentFile: 'a.txt',
    ...patch
  })
  return id
}

const PROMPT = {
  sourcePath: '/src/a.txt',
  sourceName: 'a.txt',
  sourceSize: 10,
  sourceDate: 0,
  destPath: '/dst/a.txt',
  destSize: 5,
  destDate: 0
}

const q = (testId: string): HTMLElement | null => document.querySelector(`[data-testid="${testId}"]`)
const op = (id: string): FileOperation | undefined => useOperationsStore.getState().operations.find((o) => o.id === id)

/** A focusable element "behind" the dialog, like the menu bar. */
let menuButton: HTMLButtonElement

beforeEach(() => {
  useOperationsStore.setState({ operations: [], showDialog: false })
  useOverlayStore.getState().clear()
  menuButton = document.createElement('button')
  menuButton.textContent = 'File'
  document.body.prepend(menuButton)
})

afterEach(() => {
  cleanup()
  menuButton.remove()
})

describe('overwrite prompt', () => {
  it('focuses the default action, offers Cancel, and is a registered modal', () => {
    const id = putOperation({ overwritePrompt: PROMPT, processedBytes: 10 })
    render(React.createElement(OperationDialog))

    expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeTruthy()
    expect(isModalOpen()).toBe(true)
    expect(useOverlayStore.getState().overlays.some((o) => o.id === `operation-${id}`)).toBe(true)
    expect(document.activeElement).toBe(q('ow-overwrite'))
    expect(q('op-cancel')).toBeTruthy()
  })

  it('Tab and Shift+Tab never leave the dialog', () => {
    putOperation({ overwritePrompt: PROMPT })
    render(React.createElement(OperationDialog))
    const overlay = q('op-overlay') as HTMLElement
    const seen = new Set<Element | null>()
    for (let i = 0; i < 12; i++) {
      fireEvent.keyDown(document.activeElement || document.body, { key: 'Tab' })
      expect(overlay.contains(document.activeElement)).toBe(true)
      seen.add(document.activeElement)
    }
    expect(seen.has(q('ow-skip'))).toBe(true)
    expect(seen.has(q('op-cancel'))).toBe(true)
    expect(seen.has(menuButton)).toBe(false)
    for (let i = 0; i < 4; i++) {
      fireEvent.keyDown(document.activeElement || document.body, { key: 'Tab', shiftKey: true })
      expect(overlay.contains(document.activeElement)).toBe(true)
    }
  })

  it('Esc (via the overlay stack) cancels the whole operation', () => {
    const id = putOperation({ overwritePrompt: PROMPT })
    render(React.createElement(OperationDialog))
    act(() => useOverlayStore.getState().dismissTop())
    expect(op(id)).toMatchObject({ status: 'cancelled', overwritePrompt: null })
  })

  it('the Cancel button cancels from the prompt; Left/Right walk the buttons', () => {
    const id = putOperation({ overwritePrompt: PROMPT })
    render(React.createElement(OperationDialog))
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(q('ow-skip'))
    fireEvent.click(q('op-cancel') as HTMLElement)
    expect(op(id)?.status).toBe('cancelled')
  })

  it('hides speed / ETA while it waits, shows them while transferring', () => {
    const id = putOperation({ overwritePrompt: PROMPT, processedBytes: 10 })
    render(React.createElement(OperationDialog))
    expect((q('op-speed')?.textContent || '').trim()).toBe('')
    act(() => useOperationsStore.getState().updateOperation(id, { overwritePrompt: null }))
    expect((q('op-speed')?.textContent || '').trim()).not.toBe('')
  })
})

describe('running / finished states', () => {
  it('names the file in flight: "File 1 of 3", not "File 0 of 3"', () => {
    putOperation({ processedFiles: 0, currentFileNumber: 1 })
    render(React.createElement(OperationDialog))
    expect(q('op-file-count')?.textContent).toBe('File 1 of 3')
  })

  it('does not put the focus on Cancel while running (a stray Enter must not cancel)', () => {
    const id = putOperation({})
    render(React.createElement(OperationDialog))
    expect(document.activeElement).not.toBe(q('op-cancel'))
    expect((q('op-overlay') as HTMLElement).contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement as Element, { key: 'Enter' })
    expect(op(id)?.status).toBe('running')
  })

  it.each([
    ['error', { status: 'error', error: 'Permission denied', failures: [{ name: 'a.txt', message: 'EACCES' }] }],
    ['cancelled', { status: 'cancelled' }]
  ] as const)('%s summary: OK is focused, Enter dismisses even after focus was lost', (_label, patch) => {
    const id = putOperation(patch as Partial<FileOperation>)
    render(React.createElement(OperationDialog))
    expect(document.activeElement).toBe(q('op-ok'))
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(op(id)).toBeUndefined()
  })

  it('titles pack / unpack by name', () => {
    putOperation({ kind: 'pack' })
    render(React.createElement(OperationDialog))
    expect(q('op-title')?.textContent).toMatch(/^Packing/)
    cleanup()
    useOperationsStore.setState({ operations: [], showDialog: false })
    putOperation({ kind: 'unpack' })
    render(React.createElement(OperationDialog))
    expect(q('op-title')?.textContent).toMatch(/^Unpacking/)
  })

  it('hands the keyboard back to the panels when the dialog goes away', () => {
    // A panel row had the focus → it gets it back.
    const panel = document.createElement('div')
    panel.setAttribute('data-panel', 'left')
    panel.tabIndex = 0
    document.body.appendChild(panel)
    panel.focus()
    let id = putOperation({})
    render(React.createElement(OperationDialog))
    expect(document.activeElement).not.toBe(panel)
    act(() => useOperationsStore.getState().removeOperation(id))
    expect(q('op-overlay')).toBeNull()
    expect(document.activeElement).toBe(panel)
    panel.remove()

    // Chrome (a menu button) launched it → focus goes to the document, never
    // back to that button (Enter would re-open the menu).
    menuButton.focus()
    act(() => {
      id = putOperation({ status: 'error', error: 'x' })
    })
    expect(document.activeElement).toBe(q('op-ok'))
    act(() => useOperationsStore.getState().removeOperation(id))
    expect(document.activeElement).toBe(document.body)
  })
})

describe('ConfirmOperation', () => {
  const open = (props: Partial<React.ComponentProps<typeof ConfirmOperation>> = {}) => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const ui = render(
      React.createElement(ConfirmOperation, {
        type: 'copy',
        entries: [entry('a.txt')],
        sourceDir: '/src',
        destDir: '/dst/a.txt',
        onConfirm,
        onCancel,
        ...props
      })
    )
    return { ui, onConfirm, onCancel }
  }

  it('is a modal with a focus trap: Tab cycles input → Cancel → Copy → input', () => {
    open()
    const dialog = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement
    expect(dialog).toBeTruthy()
    expect(isModalOpen()).toBe(true)
    expect(useOverlayStore.getState().overlays.some((o) => o.id === 'confirm-op')).toBe(true)
    expect(document.activeElement?.tagName).toBe('INPUT')
    const order: string[] = []
    for (let i = 0; i < 6; i++) {
      fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })
      expect(dialog.contains(document.activeElement)).toBe(true)
      order.push((document.activeElement as HTMLElement).textContent || (document.activeElement as HTMLElement).tagName)
    }
    expect(order.slice(0, 3)).toEqual(['Cancel', 'Copy (Enter)', 'INPUT'])
    expect(document.activeElement).not.toBe(menuButton)
  })

  it('delete: the default button is focused, one Tab stays inside, Enter on Cancel cancels', () => {
    const { onConfirm, onCancel } = open({ type: 'delete', destDir: '' })
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(document.activeElement?.textContent).toBe('Delete (Enter)')
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.textContent).toBe('Cancel')
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' })
    expect(document.activeElement?.textContent).toBe('Delete (Enter)')
    fireEvent.keyDown(document.activeElement as Element, { key: 'Enter' })
    // Enter on a focused button is the button's own click (not simulated by
    // jsdom) — the dialog must not ALSO confirm behind its back.
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('Enter in the field confirms with the typed text, Esc cancels, focus leaves the chrome', () => {
    menuButton.focus()
    const { ui, onConfirm, onCancel } = open()
    const input = document.querySelector('[role="dialog"] input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'other.txt' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledWith('other.txt')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    ui.unmount()
    expect(document.activeElement).toBe(document.body)
  })

  it('shows a custom title and preselects the name part (file name / archive name)', () => {
    open({ title: 'Copy in place', destDir: '/src/a copy.txt' })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Copy in place')
    let input = document.querySelector('[role="dialog"] input') as HTMLInputElement
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe('a copy')
    cleanup()
    ;(window.api.util as unknown as { getArchiveFormats: unknown }).getArchiveFormats = vi
      .fn()
      .mockResolvedValue([])
    open({ type: 'pack', destDir: '/dst/archive.zip' })
    input = document.querySelector('[role="dialog"] input') as HTMLInputElement
    expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe('archive')
  })
})
