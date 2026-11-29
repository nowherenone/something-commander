import React, { useEffect, useId, useRef } from 'react'
import { useOverlayStore } from '../../stores/overlay-store'
import styles from '../../styles/dialogs.module.css'

/** Things Tab can land on inside a dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Where focus goes when a dialog closes. It returns to what had it before only
 * when that is a place the user was working in: a file panel, a text field, or
 * another dialog still open underneath. Anything else (a menubar button, a
 * function-key button, a tab) is chrome that merely launched the dialog —
 * handing focus back to it left Enter/arrows driving that control instead of
 * the panels, so the keyboard goes to the document (the panels) instead.
 */
export function focusTargetAfterClose(prev: Element | null): HTMLElement | null {
  if (!(prev instanceof HTMLElement) || !prev.isConnected || prev === document.body) return null
  const isTextField =
    prev instanceof HTMLTextAreaElement ||
    prev.isContentEditable ||
    (prev instanceof HTMLInputElement &&
      !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(prev.type))
  if (isTextField) return prev
  if (prev.closest('[role="dialog"][aria-modal="true"]')) return prev
  if (prev.closest('[data-panel]')) return prev
  return null
}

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
      const target = focusTargetAfterClose(previouslyFocused.current)
      if (target) {
        target.focus()
        return
      }
      // Back to the panels: nothing keeps focus (the dialog's own focused
      // element is being removed; a stray chrome button must not inherit it).
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) active.blur()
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

    /** Only the top-most dialog traps (dialogs can stack). */
    const isTop = (): boolean => {
      const open = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      return open[open.length - 1] === overlayRef.current
    }

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return
      const self = overlayRef.current
      const box = dialogRef.current
      if (!self || !box) return
      if (!isTop()) return

      // Skip controls that are not rendered (display:none). Without layout
      // information at all (the dialog itself reports no boxes) keep them all.
      const laidOut = box.getClientRects().length > 0
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !laidOut || el.getClientRects().length > 0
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

    // Second line of defence: whatever moves focus (a click on the backdrop's
    // neighbours, code calling .focus(), a Tab some handler let through), it
    // may not come to rest outside the top dialog while that dialog is open.
    const onFocusIn = (e: FocusEvent): void => {
      const box = dialogRef.current
      const target = e.target
      if (!box || !(target instanceof Node) || box.contains(target)) return
      if (!isTop()) return
      // Toasts float above dialogs and stay usable.
      if (target instanceof Element && target.closest('[data-toast], [role="status"], [role="alert"]')) return
      box.focus()
    }

    // Capture phase on window: this runs before any dialog's own key handler,
    // so a handler that stops propagation can no longer let Tab escape.
    window.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn)
    }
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
