import { useCallback, useEffect, useState } from 'react'

/**
 * Soft line wrapping for the viewer and the editor: one switch, remembered
 * across windows and restarts. It lives in localStorage (shared by every
 * window of the app) rather than the settings store, which only the main
 * window loads and writes.
 */
export const WORD_WRAP_KEY = 'sc-text-wrap'

export function readWordWrap(): boolean {
  try {
    return localStorage.getItem(WORD_WRAP_KEY) !== 'off'
  } catch {
    return true
  }
}

export function useWordWrap(): [boolean, (on: boolean) => void, () => void] {
  const [wrap, setWrapState] = useState(readWordWrap)

  const setWrap = useCallback((on: boolean) => {
    setWrapState(on)
    try {
      localStorage.setItem(WORD_WRAP_KEY, on ? 'on' : 'off')
    } catch {
      /* not remembered, still applied */
    }
  }, [])

  const toggle = useCallback(() => setWrap(!wrap), [setWrap, wrap])

  // Another viewer / editor window flipped it.
  useEffect(() => {
    const onStorage = (e: StorageEvent): void => {
      if (e.key === WORD_WRAP_KEY) setWrapState(readWordWrap())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return [wrap, setWrap, toggle]
}
