import React, { useLayoutEffect, useRef, useState } from 'react'
import styles from '../styles/viewer.module.css'

interface GoToLineProps {
  /** Lines known so far (the input's upper bound). */
  maxLine: number
  /** Shown when more lines may still be loading ("1–5,000+"). */
  more?: boolean
  onGo: (line: number) => void
  onClose: () => void
  /** Hex view: ask for a byte offset (hex) and go to the row that holds it. */
  bytesPerLine?: number
}

/**
 * Ctrl+G: a small box in the status bar that takes a line number. Enter jumps
 * there (clamped to the file), Esc or leaving the box closes it.
 */
export function GoToLine({ maxLine, more, onGo, onClose, bytesPerLine }: GoToLineProps): React.JSX.Element {
  const byOffset = !!bytesPerLine
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  // Focus on mount, before paint: digits typed right after Ctrl+G land here.
  useLayoutEffect(() => {
    inputRef.current?.focus()
  }, [])
  const parsed = byOffset ? Number.parseInt(value.replace(/^0x/i, ''), 16) : Number.parseInt(value, 10)
  const n = byOffset ? Math.floor(parsed / bytesPerLine!) + 1 : parsed
  const valid = Number.isFinite(n) && n >= 1
  return (
    <form
      className={styles.goToLine}
      data-testid="goto-line"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) onGo(Math.min(n, Math.max(1, maxLine)))
      }}
    >
      <label htmlFor="goto-line-input">{byOffset ? 'Go to offset' : 'Go to line'}</label>
      <input
        id="goto-line-input"
        ref={inputRef}
        className={styles.searchInput}
        style={{ width: 90 }}
        inputMode="numeric"
        value={value}
        placeholder={byOffset ? 'hex, e.g. 1F40' : `1–${maxLine.toLocaleString()}${more ? '+' : ''}`}
        onChange={(e) => setValue(byOffset ? e.target.value.replace(/[^\dA-Fa-fxX]/g, '') : e.target.value.replace(/[^\d]/g, ''))}
        onBlur={onClose}
        aria-label={byOffset ? 'Byte offset (hex)' : 'Line number'}
      />
    </form>
  )
}
