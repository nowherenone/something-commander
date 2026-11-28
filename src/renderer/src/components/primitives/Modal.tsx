import React, { useEffect, useId, useRef } from 'react'
import { useOverlayStore } from '../../stores/overlay-store'
import styles from '../../styles/dialogs.module.css'

/** Things Tab can land on inside a dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface ModalProps {
  id?: string
  onClose: () => void
  title?: string
  width?: number | string
  wide?: boolean
  closeOnOverlayClick?: boolean
  closeOnEscape?: boolean
  children: React.ReactNode
  footer?: React.ReactNode
  bodyStyle?: React.CSSProperties
  dialogStyle?: React.CSSProperties
}

export function Modal({
  id,
  onClose,
  title,
  width,
  wide,
  closeOnOverlayClick = true,
  closeOnEscape = true,
  children,
  footer,
  bodyStyle,
  dialogStyle
}: ModalProps): React.JSX.Element {
  const previouslyFocused = useRef<Element | null>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const reactId = useId()
  // Stable across renders (a Date.now() id re-registered the overlay each render).
  const overlayId = id || `modal-${reactId}`
  const titleId = `${reactId}-title`

  useEffect(() => {
    previouslyFocused.current = document.activeElement
    return () => {
      const prev = previouslyFocused.current as HTMLElement | null
      if (prev && typeof prev.focus === 'function') prev.focus()
    }
  }, [])

  useEffect(() => {
    if (!closeOnEscape) return
    const overlay = useOverlayStore.getState()
    overlay.push({ id: overlayId, onEscape: onClose })
    return () => {
      // Only pop if still top to avoid removing wrong one
      if (overlay.isTop(overlayId)) {
        overlay.pop()
      }
    }
  }, [closeOnEscape, onClose, overlayId])

  // Focus trap: Tab cycles inside the dialog and can never reach the panels
  // or the menu bar behind it. If nothing inside asked for focus (autoFocus),
  // the dialog itself takes it so the first Tab starts from within.
  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
      const self = overlayRef.current
      const box = dialogRef.current
      if (!self || !box) return
      // Only the top-most dialog traps (dialogs can stack).
      const open = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (open[open.length - 1] !== self) return

      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.getClientRects().length > 0
      )
      e.preventDefault()
      if (items.length === 0) {
        box.focus()
        return
      }
      const idx = items.indexOf(document.activeElement as HTMLElement)
      const next = e.shiftKey
        ? idx <= 0
          ? items.length - 1
          : idx - 1
        : idx === -1 || idx === items.length - 1
          ? 0
          : idx + 1
      items[next].focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const mergedDialogStyle: React.CSSProperties = { ...dialogStyle }
  if (width !== undefined) mergedDialogStyle.width = width

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={title !== undefined ? titleId : undefined}
      ref={overlayRef}
      className={styles.overlay}
      onClick={closeOnOverlayClick ? onClose : undefined}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`${styles.dialog} ${wide ? styles.dialogWide : ''}`}
        style={mergedDialogStyle}
        onClick={(e) => e.stopPropagation()}
      >
        {title !== undefined && (
          <div id={titleId} className={styles.dialogTitle}>
            {title}
          </div>
        )}
        <div className={styles.dialogBody} style={bodyStyle}>
          {children}
        </div>
        {footer && <div className={styles.dialogFooter}>{footer}</div>}
      </div>
    </div>
  )
}
