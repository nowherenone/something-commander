import { useEffect } from 'react'

interface UseEscapeKeyOptions {
  capture?: boolean
}

/**
 * useEscapeKey - shared Escape handler.
 * - Listens at window level (capture phase by default).
 * - ONE press always runs the handler, whatever has focus. (It used to spend
 *   the first press on silently blurring a focused text field: "Esc close"
 *   then needed two presses and left the editor unable to type or save.)
 * - Prevents default + stops propagation to avoid fights between handlers.
 */
export function useEscapeKey(
  handler: () => void,
  options: UseEscapeKeyOptions = {}
): void {
  const { capture = true } = options

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      handler()
    }

    window.addEventListener('keydown', onKeyDown, { capture })
    return () => window.removeEventListener('keydown', onKeyDown, { capture })
  }, [handler, capture])
}
