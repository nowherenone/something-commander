/**
 * UX day-2 walkthrough — operations found on screen:
 *  - F5/F6 on a folder while the other panel is INSIDE that folder refused to
 *    open the dialog at all ("Cannot copy into self or subfolder", for a move
 *    too). The dialog must open with the default target; only confirming a
 *    target inside the folder is refused, with wording that fits the operation.
 *  - A failed / cancelled operation kept the headline "Copying".
 *  - Dialog paths were cut at the END ("/tmp/claude-1000/-home-nowhere…"), so
 *    FROM and TO looked identical.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { act, render, renderHook } from '@testing-library/react'
import { useFileOperations, intoSelfMessage } from '../renderer/src/hooks/useFileOperations'
import { usePanelStore, type TabState } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOperationsStore } from '../renderer/src/stores/operations-store'
import { showToast } from '../renderer/src/components/layout/Toast'
import { operationTitle } from '../renderer/src/components/dialogs/OperationDialog'
import { TailPath } from '../renderer/src/components/primitives/TailPath'
import type { Entry } from '../shared/types'

vi.mock('../renderer/src/components/layout/Toast', () => ({ showToast: vi.fn() }))
vi.mock('../renderer/src/services/file-operation-service', () => ({
  startOperationQueue: () => () => {},
  resolveOverwriteAction: vi.fn(),
  getLiveTransferProgress: () => null,
  operationLabels: () => ({ doing: 'Copying', done: 'Copied', noun: 'Copy' })
}))

function entry(id: string, name: string, isContainer = false): Entry {
  return {
    id,
    name,
    isContainer,
    size: isContainer ? -1 : 10,
    modifiedAt: 0,
    mimeType: '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

function setPanel(panelId: 'left' | 'right', patch: Partial<TabState>): void {
  usePanelStore.setState((s) => {
    const panel = s[panelId]
    return {
      [panelId]: {
        ...panel,
        tabs: panel.tabs.map((t) =>
          t.id === panel.activeTabId ? { ...t, parentId: 'x', selectedEntryIds: new Set<string>(), ...patch } : t
        )
      }
    } as Partial<ReturnType<typeof usePanelStore.getState>>
  })
}

const LOCAL = 'local-filesystem'
const n1 = entry('/dl/n1', 'n1', true)
const toastTexts = (): string[] => vi.mocked(showToast).mock.calls.map((c) => String(c[0]))

describe('F5 / F6 on a folder while the other panel is inside it', () => {
  beforeEach(() => {
    vi.mocked(showToast).mockClear()
    useOperationsStore.setState({ operations: [], showDialog: false })
    useAppStore.setState({ activePanel: 'left' })
    vi.mocked(window.api.plugins.statEntry).mockReset().mockResolvedValue(null)
    // Left: /dl with the cursor on folder n1. Right: inside /dl/n1.
    setPanel('left', { pluginId: LOCAL, locationId: '/dl', locationDisplay: '/dl', entries: [n1], cursorIndex: 1 })
    setPanel('right', { pluginId: LOCAL, locationId: '/dl/n1', locationDisplay: '/dl/n1', entries: [] })
  })

  it.each([
    ['handleMove', 'move'],
    ['handleCopy', 'copy']
  ] as const)('%s opens the dialog with the default target filled in', (handler, type) => {
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current[handler]())
    expect(toastTexts()).toEqual([])
    expect(result.current.pendingOp).toMatchObject({ type, targetLocationId: '/dl/n1' })
  })

  it.each([
    ['handleMove', 'Cannot move a folder into itself'],
    ['handleCopy', 'Cannot copy a folder into itself']
  ] as const)('%s: confirming a target inside the folder is refused and the dialog stays', async (handler, msg) => {
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current[handler]())
    await act(async () => {
      await result.current.confirmOperation('/dl/n1/n2/')
    })
    expect(toastTexts()).toContain(msg)
    expect(result.current.pendingOp).not.toBeNull()
    expect(useOperationsStore.getState().operations).toEqual([])
  })

  it('a different target typed in the same dialog goes through', async () => {
    const { result } = renderHook(() => useFileOperations())
    act(() => result.current.handleMove())
    await act(async () => {
      await result.current.confirmOperation('/elsewhere/')
    })
    expect(result.current.pendingOp).toBeNull()
    expect(useOperationsStore.getState().operations[0]).toMatchObject({ type: 'move' })
  })

  it('the message names the operation', () => {
    expect(intoSelfMessage('move')).toMatch(/move/i)
    expect(intoSelfMessage('copy')).toMatch(/copy/i)
  })
})

describe('operation dialog headline follows the state', () => {
  const labels = { doing: 'Copying', noun: 'Copy' }
  it('says what happened once the operation stopped', () => {
    expect(operationTitle(labels, 'running', false)).toBe('Copying')
    expect(operationTitle(labels, 'enumerating', false)).toBe('Copying')
    expect(operationTitle(labels, 'error', true)).toBe('Copy failed')
    expect(operationTitle({ doing: 'Moving', noun: 'Move' }, 'error', false)).toBe('Move failed')
    expect(operationTitle(labels, 'cancelled', false)).toBe('Copy cancelled')
    expect(operationTitle(labels, 'done', true)).toBe('Copy finished with errors')
  })
})

describe('dialog paths keep their tail', () => {
  it('TailPath renders the whole path in an isolated LTR run with a tooltip', () => {
    const p = '/tmp/claude-1000/very/long/prefix/day/other'
    const { container } = render(<TailPath path={p} className="x" testId="op-to" />)
    const el = container.querySelector('[data-testid="op-to"]')!
    expect(el.classList.contains('path-tail')).toBe(true)
    expect(el.getAttribute('title')).toBe(p)
    expect(el.querySelector('bdi')?.textContent).toBe(p)
  })

  it('global.css cuts .path-tail at the start (rtl box, ellipsis)', () => {
    const css = readFileSync(resolve(__dirname, '../renderer/src/styles/global.css'), 'utf8')
    const rule = /\.path-tail\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toMatch(/direction:\s*rtl/)
    expect(rule).toMatch(/text-overflow:\s*ellipsis/)
    expect(rule).toMatch(/white-space:\s*nowrap/)
    expect(css).toMatch(/\.path-tail\s*>\s*bdi\s*\{[^}]*direction:\s*ltr/)
  })

  it('the copy/move/unpack dialogs and the confirm dialog use it for their paths', () => {
    const read = (f: string): string =>
      readFileSync(resolve(__dirname, '../renderer/src/components/dialogs', f), 'utf8')
    expect(read('OperationDialog.tsx')).toMatch(/<TailPath[^>]*testId="op-to"/)
    expect(read('OperationDialog.tsx')).toMatch(/testId="op-from"/)
    expect(read('ConfirmOperation.tsx')).toMatch(/<TailPath[^>]*path=\{sourceDir\}/)
  })
})
