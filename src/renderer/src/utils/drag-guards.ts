import { useDragStore } from '../stores/drag-store'

/** Ignore "button is up" signals this soon after a drag starts (hand-off to the OS drag). */
const HANDOFF_GRACE_MS = 400

/**
 * Window-level drag hygiene, installed once per renderer window:
 *
 *  - A drop that no component claimed must never reach Chromium's default,
 *    which is to navigate the whole window to the dropped file.
 *  - A native (OS-level) drag gives no `dragend`, so the drag store would
 *    describe that drag forever. Pointer events are withheld while a drag is
 *    in flight; the first one that arrives with no button held proves the
 *    drag is over.
 */
export function installDragGuards(target: Window = window): () => void {
  const onDragOver = (e: DragEvent): void => {
    if (e.defaultPrevented) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  }
  const onDrop = (e: DragEvent): void => {
    if (!e.defaultPrevented) {
      e.preventDefault()
      useDragStore.getState().endDrag()
    }
  }
  const onDragEnd = (): void => useDragStore.getState().endDrag()
  const onPointer = (e: MouseEvent): void => {
    const s = useDragStore.getState()
    if (!s.isDragging || e.buttons !== 0) return
    if (Date.now() - s.dragStartedAt < HANDOFF_GRACE_MS) return
    s.endDrag()
  }

  target.addEventListener('dragover', onDragOver)
  target.addEventListener('drop', onDrop)
  target.addEventListener('dragend', onDragEnd)
  target.addEventListener('mousemove', onPointer)
  target.addEventListener('mousedown', onPointer)
  target.addEventListener('mouseup', onPointer)
  return () => {
    target.removeEventListener('dragover', onDragOver)
    target.removeEventListener('drop', onDrop)
    target.removeEventListener('dragend', onDragEnd)
    target.removeEventListener('mousemove', onPointer)
    target.removeEventListener('mousedown', onPointer)
    target.removeEventListener('mouseup', onPointer)
  }
}
