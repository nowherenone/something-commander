import React, { useCallback, useRef } from 'react'
import { useAppStore } from '../../stores/app-store'

export function Splitter(): React.JSX.Element {
  const setSplitRatio = useAppStore((s) => s.setSplitRatio)
  const splitRatio = useAppStore((s) => s.splitRatio)
  const isDragging = useRef(false)

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      isDragging.current = true
      const handle = e.currentTarget as HTMLElement
      const container = handle.parentElement!
      handle.dataset.dragging = 'true'

      const onMouseMove = (e: MouseEvent): void => {
        if (!isDragging.current) return
        const rect = container.getBoundingClientRect()
        const ratio = (e.clientX - rect.left) / rect.width
        setSplitRatio(ratio)
      }

      const onMouseUp = (): void => {
        isDragging.current = false
        delete handle.dataset.dragging
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }

      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', onMouseUp)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    },
    [setSplitRatio]
  )

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panels"
      aria-valuemin={15}
      aria-valuemax={85}
      aria-valuenow={Math.round(splitRatio * 100)}
      title="Drag to resize · double-click to reset"
      onMouseDown={onMouseDown}
      onDoubleClick={() => setSplitRatio(0.5)}
    />
  )
}
