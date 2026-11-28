import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore, type PanelId } from '../../stores/app-store'
import { usePanelStore } from '../../stores/panel-store'
import { QUICK_FILTER_EVENT } from '../../commands/panel-commands'
import styles from '../../styles/quickfilter.module.css'

/**
 * Quick filter (Ctrl+S, or Ctrl+Alt+letter to start with that letter): narrows
 * the listing to names containing the typed text. The arrows keep driving the
 * file list while typing; Enter opens the cursor row (filter kept), Esc
 * clears it.
 */
export function QuickFilterBar({ panelId }: { panelId: PanelId }): React.JSX.Element | null {
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [focusRequest, setFocusRequest] = useState({ tick: 0, seeded: false })
  const tab = usePanelStore((s) => s.getActiveTab(panelId))
  const filter = tab.filter
  const shown = tab.entries.length
  const total = (tab.unfilteredEntries ?? tab.entries).length

  useEffect(() => {
    const onOpen = (e: Event): void => {
      const detail = (e as CustomEvent<{ panelId: PanelId; seed?: string }>).detail
      if (detail?.panelId !== panelId) return
      if (detail.seed) usePanelStore.getState().setFilter(panelId, detail.seed)
      setEditing(true)
      setFocusRequest((n) => ({ tick: n.tick + 1, seeded: !!detail.seed }))
    }
    window.addEventListener(QUICK_FILTER_EVENT, onOpen)
    return () => window.removeEventListener(QUICK_FILTER_EVENT, onOpen)
  }, [panelId])

  // Focus after the bar has rendered (it may have just been mounted).
  useEffect(() => {
    if (focusRequest.tick === 0) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (focusRequest.seeded) el.setSelectionRange(el.value.length, el.value.length)
    else el.select()
  }, [focusRequest])

  // Cleared from outside (Esc in the file list, navigation): put the bar away.
  useEffect(() => {
    if (!filter && document.activeElement !== inputRef.current) setEditing(false)
  }, [filter])

  const clear = useCallback(() => {
    usePanelStore.getState().setFilter(panelId, '')
    setEditing(false)
    inputRef.current?.blur()
  }, [panelId])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const store = usePanelStore.getState()
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        clear()
      } else if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Total Commander: Enter in the quick filter opens the row under the
        // cursor (a folder, a file, a bookmark on the Filesystems page) in
        // ONE press. The filter stays; the keyboard goes back to the list and
        // the same Enter is handed to it.
        e.preventDefault()
        e.stopPropagation()
        inputRef.current?.blur()
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: e.shiftKey }))
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const t = store.getActiveTab(panelId)
        store.setCursor(panelId, t.cursorIndex + (e.key === 'ArrowUp' ? -1 : 1))
      } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Plain Tab switches panels. Ctrl+Tab is "next tab": it is left alone
        // so the panel shortcuts handle it.
        e.preventDefault()
        e.stopPropagation()
        inputRef.current?.blur()
        useAppStore.getState().toggleActivePanel()
      }
    },
    [panelId, clear]
  )

  if (!editing && !filter) return null

  return (
    <div className={styles.bar} onClick={(e) => e.stopPropagation()}>
      <span className={styles.label}>Filter</span>
      <input
        ref={inputRef}
        data-quick-filter=""
        className={styles.input}
        value={filter}
        placeholder="Type to narrow the list"
        spellCheck={false}
        autoComplete="off"
        aria-label="Quick filter"
        onChange={(e) => usePanelStore.getState().setFilter(panelId, e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (!usePanelStore.getState().getActiveTab(panelId).filter) setEditing(false)
        }}
      />
      {filter && (
        <span className={`${styles.count} ${shown === 0 ? styles.countEmpty : ''}`} aria-live="polite">
          {shown} of {total}
        </span>
      )}
      <button
        className={styles.clear}
        onClick={clear}
        aria-label="Clear filter"
        title="Clear filter (Esc)"
      >
        ✕
      </button>
    </div>
  )
}
