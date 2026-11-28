import React, { useState, useCallback, useEffect, useRef } from 'react'
import { formatSize } from '../../utils/format'
import { useSizeFormat } from '../../stores/settings-store'
import { useAppStore } from '../../stores/app-store'
import { usePanelStore } from '../../stores/panel-store'
import { friendlyError } from '../../utils/friendly-error'
import {
  SEARCH_LIMIT,
  parentOfResult,
  searchArchiveListing,
  searchScopeFor,
  type SearchResult,
  type SearchScope
} from '../../utils/search-scope'
import { EntryIcon } from '../icons'
import { Modal } from '../primitives/Modal'
import styles from '../../styles/dialogs.module.css'

interface SearchDialogProps {
  searchRoot: string
  onClose: () => void
  /**
   * Go to the folder that lists the result. The second argument is the
   * result itself, so the receiver can put the cursor on it.
   */
  onNavigateTo: (path: string, fileName?: string) => void
}

/** The last search of this session: reopening the dialog shows it again. */
interface Remembered {
  scopeKey: string
  pattern: string
  contentPattern: string
  results: SearchResult[]
  truncated: boolean
  searched: boolean
  activeIndex: number
}
let remembered: Remembered | null = null

/** Test hook: forget the remembered search. */
export function resetSearchMemory(): void {
  remembered = null
}

let searchCounter = 0

export function SearchDialog({
  searchRoot,
  onClose,
  onNavigateTo
}: SearchDialogProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  // The scope comes from the active panel itself (plugin + location id); the
  // `searchRoot` prop is only its display text.
  const [scope] = useState<SearchScope>(() => {
    const tab = usePanelStore.getState().getActiveTab(useAppStore.getState().activePanel)
    return searchScopeFor(tab)
  })
  const scopeKey = scope.kind === 'none' ? `none:${scope.label}` : `${scope.kind}:${scope.root}`
  const sameScope = remembered?.scopeKey === scopeKey
  const scopeLabel = scope.label || searchRoot

  const [pattern, setPattern] = useState(remembered?.pattern ?? '*')
  const [contentPattern, setContentPattern] = useState(
    scope.kind === 'local' ? remembered?.contentPattern ?? '' : ''
  )
  const [results, setResults] = useState<SearchResult[]>(sameScope ? remembered!.results : [])
  const [truncated, setTruncated] = useState(sameScope ? remembered!.truncated : false)
  const [isSearching, setIsSearching] = useState(false)
  const [searched, setSearched] = useState(sameScope ? remembered!.searched : false)
  const [stopped, setStopped] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(sameScope ? remembered!.activeIndex : 0)

  const patternRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const runningId = useRef<string | null>(null)
  const cancelledRun = useRef<string | null>(null)

  // Remember the dialog's state for the next time it opens.
  useEffect(() => {
    remembered = { scopeKey, pattern, contentPattern, results, truncated, searched, activeIndex }
  }, [scopeKey, pattern, contentPattern, results, truncated, searched, activeIndex])

  // Closing the dialog mid-search stops the walk too.
  useEffect(
    () => () => {
      if (runningId.current) void window.api.util.cancelSearch?.(runningId.current)
    },
    []
  )

  const handleSearch = useCallback(async () => {
    if (!pattern.trim() || scope.kind === 'none' || runningId.current) return
    const id = `search-${Date.now()}-${++searchCounter}`
    runningId.current = id
    setIsSearching(true)
    setResults([])
    setTruncated(false)
    setStopped(false)
    setFailure(null)
    setSearched(true)
    setActiveIndex(0)

    try {
      let found: SearchResult[]
      if (scope.kind === 'archive') {
        const listing = await window.api.util.enumerateFiles('archive', [scope.root], '')
        found = searchArchiveListing(listing, scope.root, pattern.trim(), SEARCH_LIMIT + 1)
      } else {
        found = await window.api.util.searchFiles(
          scope.root,
          pattern.trim(),
          contentPattern.trim(),
          SEARCH_LIMIT + 1,
          id
        )
      }
      // One more than shown was asked for: getting it means "there are more".
      setTruncated(found.length > SEARCH_LIMIT)
      setResults(found.slice(0, SEARCH_LIMIT))
      setStopped(cancelledRun.current === id)
    } catch (err) {
      setFailure(friendlyError(err))
    }

    runningId.current = null
    setIsSearching(false)
  }, [scope, pattern, contentPattern])

  const stopSearch = useCallback(() => {
    const id = runningId.current
    if (!id) return
    cancelledRun.current = id
    void window.api.util.cancelSearch?.(id)
  }, [])

  // Esc: a running search is stopped and the dialog stays (with what was
  // found so far); otherwise the dialog closes.
  const escapeOrClose = useCallback(() => {
    if (isSearching) stopSearch()
    else onClose()
  }, [isSearching, stopSearch, onClose])

  const handleGoTo = useCallback(
    (result: SearchResult) => {
      if (scope.kind === 'none') return
      // Navigate to the folder that lists the result; the name lets the
      // caller put the cursor on the file.
      onNavigateTo(parentOfResult(result.path, scope.kind), result.name)
      onClose()
    },
    [onNavigateTo, onClose, scope.kind]
  )

  const viewResult = useCallback(
    (result: SearchResult) => {
      if (result.isDirectory || scope.kind === 'none') return
      const pluginId = scope.kind === 'archive' ? 'archive' : 'local-filesystem'
      void window.api.util.openViewerWindow(pluginId, result.path, result.name)
    },
    [scope.kind]
  )

  const hasResults = results.length > 0

  const focusList = useCallback(
    (index: number) => {
      if (results.length === 0) return
      setActiveIndex(Math.max(0, Math.min(index, results.length - 1)))
      listRef.current?.focus()
    },
    [results.length]
  )

  // Keep the active row in view while walking with the keyboard.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row="${activeIndex}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex])

  const onFieldKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void handleSearch()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      escapeOrClose()
    } else if (e.key === 'ArrowDown' && hasResults) {
      // Down from the fields moves into the results.
      e.preventDefault()
      focusList(activeIndex)
    }
  }

  const onListKeyDown = (e: React.KeyboardEvent): void => {
    if (!hasResults) return
    const page = 10
    let next: number | null = null
    switch (e.key) {
      case 'ArrowDown': next = activeIndex + 1; break
      case 'ArrowUp':
        if (activeIndex === 0) {
          e.preventDefault()
          patternRef.current?.focus()
          return
        }
        next = activeIndex - 1
        break
      case 'PageDown': next = activeIndex + page; break
      case 'PageUp': next = activeIndex - page; break
      case 'Home': next = 0; break
      case 'End': next = results.length - 1; break
      case 'Enter':
        e.preventDefault()
        e.stopPropagation()
        handleGoTo(results[activeIndex])
        return
      case 'F3':
        e.preventDefault()
        e.stopPropagation()
        viewResult(results[activeIndex])
        return
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        escapeOrClose()
        return
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
    setActiveIndex(Math.max(0, Math.min(next, results.length - 1)))
  }

  const countText = `${results.length.toLocaleString()} result${results.length !== 1 ? 's' : ''}`
  const footerNote = isSearching
    ? 'Searching… Esc stops'
    : failure
      ? ''
      : !searched
        ? ''
        : truncated
          ? `Showing the first ${SEARCH_LIMIT} matches — there are more. Narrow the name or text to see the rest.`
          : `${stopped ? 'Stopped — ' : ''}${countText}${
              hasResults ? ' · ↓ into the list · Enter goes to the file · F3 views it' : ''
            }`

  return (
    <Modal
      id="search"
      title="Search Files"
      onClose={escapeOrClose}
      closeOnOverlayClick={false}
      dialogStyle={{ width: '70vw', height: '70vh' }}
      bodyStyle={{ display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      footer={
        <>
          <span className={styles.footerNote} role="status">
            {footerNote}
          </span>
          <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className={styles.formToolbar}>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>File name</span>
          <input
            ref={patternRef}
            autoFocus
            className={styles.formInput}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={onFieldKeyDown}
            onFocus={(e) => e.currentTarget.select()}
            placeholder="*.txt, report*, etc."
            spellCheck={false}
            disabled={scope.kind === 'none'}
          />
        </label>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>Containing</span>
          <input
            className={styles.formInput}
            value={contentPattern}
            onChange={(e) => setContentPattern(e.target.value)}
            onKeyDown={onFieldKeyDown}
            placeholder={
              scope.kind === 'archive'
                ? 'Not available inside archives — unpack to search file contents'
                : 'Search within files (optional)'
            }
            spellCheck={false}
            disabled={scope.kind !== 'local'}
          />
        </label>
        <div className={styles.formRow}>
          <span className={styles.formLabel}>Search in</span>
          <div className={styles.searchScope} title={scopeLabel}>
            {/* rtl + bdi: one line, truncated from the left, path kept in order */}
            <span className={styles.searchScopePath}>
              <bdi>{scopeLabel}</bdi>
            </span>
          </div>
          {isSearching ? (
            <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={stopSearch}>
              Stop (Esc)
            </button>
          ) : (
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={() => void handleSearch()}
              disabled={scope.kind === 'none'}
            >
              Search
            </button>
          )}
        </div>
      </div>
      <div
        ref={listRef}
        className={styles.searchResults}
        tabIndex={hasResults ? 0 : -1}
        role="listbox"
        aria-label="Search results"
        aria-activedescendant={hasResults ? `search-result-${activeIndex}` : undefined}
        onKeyDown={onListKeyDown}
      >
        {scope.kind === 'none' ? (
          <div className={`${styles.searchEmpty} ${styles.searchNotice}`}>{scope.reason}</div>
        ) : isSearching ? (
          <div className={styles.searchEmpty}>Searching… press Esc to stop.</div>
        ) : failure ? (
          <div className={`${styles.searchEmpty} ${styles.searchNotice}`}>Search failed: {failure}</div>
        ) : !searched ? (
          <div className={styles.searchEmpty}>Enter a name pattern and press Enter.</div>
        ) : !hasResults ? (
          <div className={styles.searchEmpty}>{stopped ? 'Stopped — nothing found so far.' : 'No files found.'}</div>
        ) : (
          <table className={styles.dataTable}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Path</th>
                <th className={styles.searchSize}>Size</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r, i) => (
                <tr
                  key={r.path}
                  id={`search-result-${i}`}
                  data-row={i}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={`${styles.searchRow} ${i === activeIndex ? styles.searchRowActive : ''}`}
                  onClick={() => focusList(i)}
                  onDoubleClick={() => handleGoTo(r)}
                >
                  <td>
                    <span
                      className={`${styles.searchName} ${r.isDirectory ? styles.searchNameDir : ''}`}
                    >
                      <EntryIcon hint={r.isDirectory ? 'folder' : 'file'} />
                      {r.name}
                    </span>
                  </td>
                  <td className={styles.searchPath} title={r.path}>
                    <bdi>{r.path}</bdi>
                  </td>
                  <td className={styles.searchSize}>
                    {r.isDirectory ? '' : formatSize(r.size, sizeFormat)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  )
}
