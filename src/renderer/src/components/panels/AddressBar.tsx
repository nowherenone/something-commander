import React, { useState, useCallback, useEffect, useRef } from 'react'
import type { PanelId } from '../../stores/app-store'
import type { BreadcrumbSegment } from '../../utils/breadcrumb-segments'
import styles from '../../styles/panels.module.css'

interface AddressBarProps {
  panelId?: PanelId
  location: string
  segments: BreadcrumbSegment[]
  /** Path separator drawn between segments. No surrounding spaces. */
  separator?: '/' | '\\'
  /**
   * Open what the user typed. Resolves to null when the panel went there, or
   * to a message ("Path not found: …") — the edit then stays open showing it.
   */
  onNavigate: (path: string) => Promise<string | null> | string | null | void
  onSegmentClick: (locationId: string | null) => void
}

export function AddressBar({
  panelId,
  location,
  segments,
  separator = '/',
  onNavigate,
  onSegmentClick
}: AddressBarProps): React.JSX.Element {
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  /** Bumped by every commit/cancel so a slow answer to an old commit is ignored. */
  const commitSeq = useRef(0)

  const startEdit = useCallback(() => {
    setEditValue(location)
    setError(null)
    setIsEditing(true)
  }, [location])

  const cancelEdit = useCallback(() => {
    commitSeq.current++
    setError(null)
    setIsEditing(false)
  }, [])

  // Ctrl+L ("focusAddressBar" command): the active panel's address bar enters
  // edit mode with the whole path selected, ready to type over.
  useEffect(() => {
    if (!panelId) return
    const onFocusRequest = (e: Event): void => {
      const detail = (e as CustomEvent<{ panelId: PanelId }>).detail
      if (detail?.panelId !== panelId) return
      startEdit()
    }
    window.addEventListener('commander:focus-address-bar', onFocusRequest)
    return () => window.removeEventListener('commander:focus-address-bar', onFocusRequest)
  }, [panelId, startEdit])

  // Select the full path once the edit input mounts.
  useEffect(() => {
    if (!isEditing) return
    inputRef.current?.select()
  }, [isEditing])

  // A long path overflows on the left, not the right: the folder you are in
  // is the part that must stay visible.
  const crumbsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = crumbsRef.current
    if (!el) return
    const anchorTail = (): void => {
      el.scrollLeft = el.scrollWidth
    }
    anchorTail()
    // The panel can change width without the location changing (window
    // resize, splitter drag): keep the tail of the path in view then too.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(anchorTail)
    observer.observe(el)
    return () => observer.disconnect()
  }, [location, isEditing])

  const commitEdit = useCallback(async () => {
    const text = editValue.trim()
    // Nothing typed, or the path we are already in: just leave the edit.
    if (!text || text === location) {
      cancelEdit()
      return
    }
    const seq = ++commitSeq.current
    let problem: string | null = null
    try {
      problem = (await onNavigate(text)) ?? null
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err)
    }
    if (seq !== commitSeq.current) return // cancelled or superseded meanwhile
    if (problem) {
      // Stay in the edit with the text selected, ready to be corrected.
      setError(problem)
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    setError(null)
    setIsEditing(false)
  }, [editValue, location, onNavigate, cancelEdit])

  if (isEditing) {
    return (
      <div className={styles.addressBar}>
        <input
          ref={inputRef}
          className={`${styles.addressInput} ${error ? styles.addressInputInvalid : ''}`}
          value={editValue}
          aria-label="Path"
          aria-invalid={error ? true : undefined}
          title={error ?? undefined}
          spellCheck={false}
          onChange={(e) => {
            setEditValue(e.target.value)
            if (error) setError(null)
          }}
          // Leaving the field abandons the edit; only Enter navigates.
          onBlur={cancelEdit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // The key belongs to this field alone: without this the same
              // Enter reached the panel and opened the row under the cursor.
              e.preventDefault()
              e.stopPropagation()
              void commitEdit()
            } else if (e.key === 'Escape' || e.key === 'Tab') {
              // Tab must not walk on into the toolbar buttons: like Esc it
              // abandons the edit and gives the keyboard back to the panels.
              e.preventDefault()
              e.stopPropagation()
              cancelEdit()
            }
          }}
          autoFocus
        />
        {error && (
          <span className={styles.addressError} role="alert">
            {error}
          </span>
        )}
      </div>
    )
  }

  return (
    <div ref={crumbsRef} className={styles.addressBar} onDoubleClick={startEdit}>
      {segments.map((seg, i) => (
        <React.Fragment key={`${seg.locationId ?? 'root'}-${i}`}>
          {i > 0 && segments[i - 1].label !== '/' && (
            <span className={styles.addressSep}>{separator}</span>
          )}
          <span
            className={
              i === segments.length - 1
                ? `${styles.addressSegment} ${styles.addressSegmentCurrent}`
                : styles.addressSegment
            }
            aria-current={i === segments.length - 1 ? 'location' : undefined}
            onClick={() => onSegmentClick(seg.locationId)}
          >
            {seg.label}
          </span>
        </React.Fragment>
      ))}
    </div>
  )
}
