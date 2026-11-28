import React, { useState, useCallback } from 'react'
import { formatSize } from '../../utils/format'
import { useSizeFormat } from '../../stores/settings-store'
import { EntryIcon } from '../icons'
import { Modal } from '../primitives/Modal'
import styles from '../../styles/dialogs.module.css'

interface SearchResult {
  path: string
  name: string
  isDirectory: boolean
  size: number
}

interface SearchDialogProps {
  searchRoot: string
  onClose: () => void
  onNavigateTo: (path: string) => void
}

export function SearchDialog({
  searchRoot,
  onClose,
  onNavigateTo
}: SearchDialogProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  const [pattern, setPattern] = useState('*')
  const [contentPattern, setContentPattern] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [searched, setSearched] = useState(false)

  const handleSearch = useCallback(async () => {
    if (!pattern.trim()) return
    setIsSearching(true)
    setResults([])
    setSearched(true)

    try {
      const res = await window.api.util.searchFiles(
        searchRoot,
        pattern.trim(),
        contentPattern.trim()
      )
      setResults(res)
    } catch (err) {
      console.error('Search error:', err)
    }

    setIsSearching(false)
  }, [searchRoot, pattern, contentPattern])

  const handleGoTo = useCallback(
    (result: SearchResult) => {
      // Navigate to the parent directory of the result
      const parentPath = result.path.replace(/[\\/][^\\/]+$/, '')
      onNavigateTo(parentPath)
      onClose()
    },
    [onNavigateTo, onClose]
  )

  const onFieldKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') handleSearch()
    if (e.key === 'Escape') onClose()
  }

  const hasResults = results.length > 0

  return (
    <Modal
      id="search"
      title="Search Files"
      onClose={onClose}
      dialogStyle={{ width: '70vw', height: '70vh' }}
      bodyStyle={{ display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      footer={
        <>
          <span className={styles.footerNote}>
            {isSearching
              ? 'Searching…'
              : searched
                ? `${results.length} result${results.length !== 1 ? 's' : ''}${
                    hasResults ? ' · click a row to go to its folder' : ''
                  }`
                : ''}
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
            autoFocus
            className={styles.formInput}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={onFieldKeyDown}
            placeholder="*.txt, report*, etc."
            spellCheck={false}
          />
        </label>
        <label className={styles.formRow}>
          <span className={styles.formLabel}>Containing</span>
          <input
            className={styles.formInput}
            value={contentPattern}
            onChange={(e) => setContentPattern(e.target.value)}
            onKeyDown={onFieldKeyDown}
            placeholder="Search within files (optional)"
            spellCheck={false}
          />
        </label>
        <div className={styles.formRow}>
          <span className={styles.formLabel}>Search in</span>
          <div className={styles.searchScope} title={searchRoot}>
            {/* rtl + bdi: one line, truncated from the left, path kept in order */}
            <span className={styles.searchScopePath}>
              <bdi>{searchRoot}</bdi>
            </span>
          </div>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={handleSearch}
            disabled={isSearching}
          >
            {isSearching ? 'Searching…' : 'Search'}
          </button>
        </div>
      </div>
      <div className={styles.searchResults}>
        {isSearching ? (
          <div className={styles.searchEmpty}>Searching…</div>
        ) : !searched ? (
          <div className={styles.searchEmpty}>Enter a name pattern and press Enter.</div>
        ) : !hasResults ? (
          <div className={styles.searchEmpty}>No files found.</div>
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
                <tr key={i} className={styles.searchRow} onClick={() => handleGoTo(r)}>
                  <td>
                    <span
                      className={`${styles.searchName} ${r.isDirectory ? styles.searchNameDir : ''}`}
                    >
                      <EntryIcon hint={r.isDirectory ? 'folder' : 'file'} />
                      {r.name}
                    </span>
                  </td>
                  <td className={styles.searchPath} title={r.path}>
                    {r.path}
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
