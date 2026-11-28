/**
 * External drops must not be hijacked by a drag store left over from an
 * earlier native drag (the "dropping files in doesn't work" bug).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { classifyDrop } from '../renderer/src/utils/drop-classify'
import { installDragGuards } from '../renderer/src/utils/drag-guards'
import { useDragStore } from '../renderer/src/stores/drag-store'
import type { Entry } from '../shared/types/entry'

const e = (id: string): Entry => ({
  id,
  name: id.split('/').pop() || id,
  isContainer: false,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

describe('classifyDrop', () => {
  const idle = { isDragging: false, draggedEntries: [] }
  const dragging = { isDragging: true, draggedEntries: [e('/home/u/a.txt'), e('/home/u/dir')] }

  it('OS files with no drag in progress are external', () => {
    expect(classifyDrop(idle, ['/tmp/x.png'])).toBe('external')
  })
  it('our own native drag coming back is internal', () => {
    expect(classifyDrop(dragging, ['/home/u/dir/', '/home/u/a.txt'])).toBe('internal')
  })
  it('different files while the store still claims a drag are external (stale store)', () => {
    expect(classifyDrop(dragging, ['/tmp/x.png'])).toBe('external')
    expect(classifyDrop(dragging, ['/home/u/a.txt'])).toBe('external')
  })
  it('an HTML-only drag (remote/archive rows) relies on the store', () => {
    expect(classifyDrop(dragging, null)).toBe('internal')
    expect(classifyDrop(idle, null)).toBe('none')
  })
})

describe('drag guards', () => {
  let dispose: () => void
  beforeEach(() => {
    dispose?.()
    useDragStore.getState().endDrag()
    dispose = installDragGuards(window)
  })

  function startDragAt(msAgo: number): void {
    useDragStore.getState().startDrag('left', [e('/home/u/a.txt')], 'local-filesystem', '/home/u')
    useDragStore.setState({ dragStartedAt: Date.now() - msAgo })
  }

  it('clears a finished native drag on the first button-up pointer event', () => {
    startDragAt(5000)
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }))
    expect(useDragStore.getState().isDragging).toBe(false)
    expect(useDragStore.getState().draggedEntries).toEqual([])
  })

  it('does not clear while the button is held or during the OS hand-off', () => {
    startDragAt(5000)
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1 }))
    expect(useDragStore.getState().isDragging).toBe(true)

    startDragAt(0)
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0 }))
    expect(useDragStore.getState().isDragging).toBe(true)
  })

  it('swallows a drop nobody handled so the window cannot navigate to the file', () => {
    startDragAt(5000)
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(useDragStore.getState().isDragging).toBe(false)

    const over = new Event('dragover', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)
  })

  it('leaves a drop that a component already handled alone', () => {
    startDragAt(5000)
    const spy = vi.spyOn(useDragStore.getState(), 'endDrag')
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    drop.preventDefault()
    window.dispatchEvent(drop)
    expect(spy).not.toHaveBeenCalled()
  })
})
