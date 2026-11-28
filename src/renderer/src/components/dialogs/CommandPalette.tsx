import React, { useEffect, useMemo, useRef, useState } from 'react'
import { COMMANDS, chordFor, fuzzyScore, isListOnlyCommand } from '../../commands/catalog'
import { activePanelShowsList } from '../../stores/app-store'
import { dispatchCommand, hasCommand } from '../../commands/registry'
import { useKeybindingsStore } from '../../stores/keybindings-store'
import { useBookmarksStore } from '../../stores/bookmarks-store'
import { usePanelStore } from '../../stores/panel-store'
import { useAppStore } from '../../stores/app-store'
import { useOverlayStore } from '../../stores/overlay-store'
import styles from '../../styles/palette.module.css'

interface PaletteItem {
  key: string
  kind: 'Command' | 'Bookmark' | 'Recent'
  label: string
  chord?: string
  run: () => void
}

const MAX_RESULTS = 40

/** Rows moved by PageUp / PageDown. */
const PAGE_STEP = 8

/** Folders worth jumping to: bookmarks, then everything either panel has visited. */
function placeItems(): PaletteItem[] {
  const go = (pluginId: string, locationId: string | null) => (): void => {
    void usePanelStore
      .getState()
      .navigateWithPlugin(useAppStore.getState().activePanel, pluginId, locationId)
  }
  const items: PaletteItem[] = useBookmarksStore.getState().bookmarks.map((b) => ({
    key: `bm:${b.id}`,
    kind: 'Bookmark',
    label: `${b.name} — ${b.path}`,
    run: go(b.pluginId, b.path)
  }))
  const seen = new Set<string>()
  const panels = usePanelStore.getState()
  for (const side of ['left', 'right'] as const) {
    for (const tab of panels[side].tabs) {
      for (const h of [...(tab.history ?? [])].reverse()) {
        if (!h.locationId) continue
        const id = `${h.pluginId}|${h.locationId}`
        if (seen.has(id)) continue
        seen.add(id)
        items.push({
          key: `hist:${id}`,
          kind: 'Recent',
          label: h.locationId,
          run: go(h.pluginId, h.locationId)
        })
      }
    }
  }
  return items
}

/**
 * Ctrl+Shift+P: every command, with its shortcut shown so the palette teaches
 * the keyboard, plus bookmarks and recently visited folders.
 */
export function CommandPalette({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const bindings = useKeybindingsStore((s) => s.bindings)

  const all = useMemo<PaletteItem[]>(() => {
    const listVisible = activePanelShowsList()
    const commands: PaletteItem[] = COMMANDS.filter(
      (c) =>
        c.id !== 'commandPalette' &&
        hasCommand(c.id) &&
        // Tree / Info / Quick View: commands that act on the hidden list are left out.
        (listVisible || !isListOnlyCommand(c.id))
    ).map((c) => ({
      key: `cmd:${c.id}`,
      kind: 'Command',
      label: c.label,
      chord: chordFor(c.id, bindings),
      run: () => void dispatchCommand(c.id)
    }))
    return [...commands, ...placeItems()]
  }, [bindings])

  const results = useMemo(() => {
    // No query: the whole command list, scrollable — it doubles as a cheat sheet.
    if (!query.trim()) return all.filter((i) => i.kind === 'Command')
    return all
      // Commands outrank folders on a tie: a short query should not surface
      // a long path above the command it names.
      .map((item) => ({
        item,
        score: fuzzyScore(query, item.label) + (item.kind === 'Command' ? 2 : 0)
      }))
      .filter((r) => fuzzyScore(query, r.item.label) >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_RESULTS)
      .map((r) => r.item)
  }, [all, query])

  useEffect(() => setIndex(0), [query])
  // Esc closes it even if focus ever leaves the input.
  useEffect(() => {
    const overlays = useOverlayStore.getState()
    overlays.push({ id: 'command-palette', onEscape: onClose })
    return () =>
      useOverlayStore.setState((s) => ({
        overlays: s.overlays.filter((o) => o.id !== 'command-palette')
      }))
  }, [onClose])
  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView?.({ block: 'nearest' })
  }, [index])

  const run = (item: PaletteItem | undefined): void => {
    if (!item) return
    onClose()
    // Let the palette unmount first so the command sees the panels focused.
    setTimeout(item.run, 0)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault()
      setIndex((i) => (results.length ? (i + 1) % results.length : 0))
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault()
      setIndex((i) => (results.length ? (i - 1 + results.length) % results.length : 0))
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      // Paging stops at the ends (no wrap), like any list.
      e.preventDefault()
      const step = e.key === 'PageDown' ? PAGE_STEP : -PAGE_STEP
      setIndex((i) => Math.min(Math.max(0, i + step), Math.max(0, results.length - 1)))
    } else if (e.key === 'Home' || e.key === 'End') {
      // The list owns Home/End; Shift keeps them for selecting query text.
      if (e.shiftKey) return
      e.preventDefault()
      setIndex(e.key === 'Home' ? 0 : Math.max(0, results.length - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(results[index])
    }
  }

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={onClose}
    >
      <div
        className={styles.palette}
        onMouseDown={(e) => {
          // Keep focus in the input (a click on the list or its scrollbar
          // would otherwise drop it to <body> and strand the palette).
          e.stopPropagation()
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
        }}
      >
        <input
          autoFocus
          className={styles.input}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Run a command or jump to a folder…"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls="command-palette-list"
          aria-activedescendant={results[index] ? `palette-${index}` : undefined}
        />
        <div className={styles.list} ref={listRef} id="command-palette-list" role="listbox">
          {results.map((item, i) => (
            <div
              key={item.key}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === index}
              className={`${styles.item} ${i === index ? styles.itemActive : ''}`}
              onMouseMove={() => setIndex(i)}
              onClick={() => run(item)}
            >
              <span className={styles.kind}>{item.kind}</span>
              {item.kind === 'Recent' ? (
                <span className={`${styles.label} ${styles.path}`} title={item.label}>
                  <bdi>{item.label}</bdi>
                </span>
              ) : (
                <span className={styles.label} title={item.kind === 'Bookmark' ? item.label : undefined}>
                  {item.label}
                </span>
              )}
              {item.chord && <span className={styles.chord}>{item.chord}</span>}
            </div>
          ))}
          {results.length === 0 && <div className={styles.empty}>Nothing matches “{query}”</div>}
        </div>
      </div>
    </div>
  )
}
