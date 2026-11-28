import React, { useEffect, useState, useCallback, useRef } from 'react'
import { formatSize } from '../utils/format'
import { useSizeFormat } from '../stores/settings-store'
import { bytesToHex, bytesToText, formatHexLines } from '../utils/hex'
import { FileContentView } from '../components/FileContentView'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { friendlyError } from '../utils/friendly-error'
import { parseEditorPath } from '../utils/editor-path'
import {
  bytesToBase64,
  entryContentBytes,
  countLines,
  displayFilePath,
  findMatchingLines,
  imageMimeType,
  lineCountLabel,
  statusSize,
  stepMatch
} from './page-utils'
import styles from '../styles/viewer.module.css'
import panelStyles from '../styles/panels.module.css'

const INITIAL_CHUNK = 512 * 1024 // 512KB for fast initial display
const LOAD_CHUNK = 1024 * 1024 // 1MB per on-demand load
const LINE_HEIGHT = 18
/** Hex view and the text view of a binary file cover this much of the file. */
const RAW_VIEW_LIMIT = 512 * 1024
/** Pictures larger than this are not decoded (they would freeze the window). */
const IMAGE_LIMIT = 32 * 1024 * 1024

interface ViewerPageProps {
  filePath: string // may be 'pluginId|entryId' or legacy path
  fileName: string
}

type ViewMode = 'text' | 'hex' | 'image'

export function ViewerPage({ filePath, fileName }: ViewerPageProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  const [fileSize, setFileSize] = useState(0)
  const [lines, setLines] = useState<string[]>([])
  const [estimatedTotalLines, setEstimatedTotalLines] = useState(0)
  const [viewMode, setViewMode] = useState<ViewMode>('text')
  const [searchText, setSearchText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isBinary, setIsBinary] = useState(false)
  // The other representation of the same file, loaded when first asked for:
  // hex lines for a text file, decoded text for a binary one.
  const [altLines, setAltLines] = useState<string[] | null>(null)
  const [altError, setAltError] = useState<string | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const [currentMatch, setCurrentMatch] = useState(-1)
  const imageMime = imageMimeType(fileName || filePath)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // The window title is the file being viewed, not the app name.
  useEffect(() => {
    if (fileName) document.title = fileName
  }, [fileName])

  // Mutable refs to avoid stale closures in async callbacks
  const linesRef = useRef<string[]>([])
  const loadedBytesRef = useRef(0)
  const loadingMoreRef = useRef(false)
  const allLoadedRef = useRef(false)
  const fileSizeRef = useRef(0)
  const isBinaryRef = useRef(false)

  useEffect(() => {
    linesRef.current = []
    loadedBytesRef.current = 0
    loadingMoreRef.current = false
    allLoadedRef.current = false

    async function loadFile(): Promise<void> {
      setLoading(true)
      setLines([])
      setEstimatedTotalLines(0)
      setError(null)
      setAltLines(null)
      setAltError(null)
      setImageUrl(null)
      setImageError(null)
      setCurrentMatch(-1)

      // Always plugin-scoped (composite pluginId|entryId or bare path → local-filesystem)
      const { pluginId, entryId } = parseEditorPath(filePath)

      try {
        const initial = await window.api.util.readEntryContent(
          pluginId,
          entryId,
          0,
          INITIAL_CHUNK
        )
        const size = initial.totalSize || 0
        setFileSize(size)
        fileSizeRef.current = size

        if (initial.error) {
          setError(initial.error)
          setLoading(false)
          return
        }

        const isBin = initial.isBinary
        isBinaryRef.current = isBin
        setIsBinary(isBin)

        // A picture opens as a picture; Text / Hex stay one click away.
        setViewMode(imageMimeType(fileName || filePath) ? 'image' : isBin ? 'hex' : 'text')

        if (isBin) {
          const hexRes = await window.api.util.readEntryContent(
            pluginId,
            entryId,
            0,
            Math.min(size || 512 * 1024, 512 * 1024)
          )
          const hexContent = hexRes.data || initial.data || ''
          const hexLines = formatHexLines(
            typeof hexContent === 'string' ? hexContent : bytesToHex(hexContent)
          )
          linesRef.current = hexLines
          allLoadedRef.current = true
          setLines(hexLines)
          setEstimatedTotalLines(hexLines.length)
        } else {
          const textContent =
            typeof initial.data === 'string' ? initial.data : String(initial.data || '')
          const textLines = textContent.split('\n')
          linesRef.current = textLines
          loadedBytesRef.current = Math.min(size, INITIAL_CHUNK)

          if (loadedBytesRef.current >= size) {
            allLoadedRef.current = true
            setEstimatedTotalLines(textLines.length)
          } else {
            const lineRate = textLines.length / Math.max(1, loadedBytesRef.current)
            setEstimatedTotalLines(Math.ceil(lineRate * size))
          }

          setLines(textLines)
        }
      } catch (err) {
        setError(friendlyError(err))
      }
      setLoading(false)
    }

    loadFile()
  }, [filePath, fileName])

  /** Raw bytes of the start of the file (for hex of a text file / text of a binary one). */
  const readRaw = useCallback(
    async (limit: number): Promise<Uint8Array> => {
      const size = fileSizeRef.current
      // Through the plugin system, like every other read here, so archives
      // and remote locations work the same as local files.
      const { pluginId, entryId } = parseEditorPath(filePath)
      const res = await window.api.util.readEntryContent(pluginId, entryId, 0, Math.min(size, limit))
      if (res.error) throw new Error(res.error)
      return entryContentBytes(res)
    },
    [filePath]
  )

  // Text ⇄ Hex: load the other representation the first time it is shown.
  const wantsAlt = !loading && !error && ((viewMode === 'hex' && !isBinary) || (viewMode === 'text' && isBinary))
  useEffect(() => {
    if (!wantsAlt || altLines !== null || altError !== null) return
    let stale = false
    readRaw(RAW_VIEW_LIMIT)
      .then((bytes) => {
        if (stale) return
        setAltLines(isBinary ? bytesToText(bytes).split('\n') : formatHexLines(bytesToHex(bytes)))
      })
      .catch((err) => {
        if (!stale) setAltError(friendlyError(err))
      })
    return () => {
      stale = true
    }
  }, [wantsAlt, altLines, altError, isBinary, readRaw])

  // Picture mode: decode the file once.
  useEffect(() => {
    if (viewMode !== 'image' || !imageMime || loading || error) return
    if (imageUrl !== null || imageError !== null) return
    if (fileSize > IMAGE_LIMIT) {
      setImageError('This picture is too large to preview — use Hex or open it in an image viewer.')
      return
    }
    let stale = false
    readRaw(IMAGE_LIMIT)
      .then((bytes) => {
        if (stale) return
        if (bytes.length === 0) setImageError('The picture could not be read.')
        else setImageUrl(`data:${imageMime};base64,${bytesToBase64(bytes)}`)
      })
      .catch((err) => {
        if (!stale) setImageError(friendlyError(err))
      })
    return () => {
      stale = true
    }
  }, [viewMode, imageMime, loading, error, imageUrl, imageError, fileSize, readRaw])

  const showingAlt = wantsAlt
  const shownLines = showingAlt ? altLines ?? [] : lines
  const shownLinesRef = useRef<string[]>(shownLines)
  shownLinesRef.current = shownLines

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || allLoadedRef.current || isBinaryRef.current) return

    loadingMoreRef.current = true
    try {
      const offset = loadedBytesRef.current
      const remaining = fileSizeRef.current - offset
      if (remaining <= 0) {
        allLoadedRef.current = true
        setEstimatedTotalLines(linesRef.current.length)
        return
      }

      const { pluginId, entryId } = parseEditorPath(filePath)
      const result = await window.api.util.readEntryContent(
        pluginId,
        entryId,
        offset,
        Math.min(LOAD_CHUNK, remaining)
      )
      const chunkData =
        typeof result.data === 'string'
          ? result.data
          : result.data
            ? bytesToText(result.data)
            : ''
      if (result.error || !chunkData) {
        allLoadedRef.current = true
        setEstimatedTotalLines(linesRef.current.length)
        return
      }
      const newLines = chunkData.split('\n')
      const current = linesRef.current
      if (current.length > 0) {
        current[current.length - 1] += newLines[0]
        linesRef.current = [...current, ...newLines.slice(1)]
      } else {
        linesRef.current = [...newLines]
      }
      loadedBytesRef.current = offset + Math.min(LOAD_CHUNK, remaining)

      if (loadedBytesRef.current >= fileSizeRef.current) {
        allLoadedRef.current = true
        setEstimatedTotalLines(linesRef.current.length)
      } else {
        const lineRate = linesRef.current.length / loadedBytesRef.current
        setEstimatedTotalLines(Math.ceil(lineRate * fileSizeRef.current))
      }

      setLines([...linesRef.current])
    } finally {
      loadingMoreRef.current = false
    }
  }, [filePath])

  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // Esc closes the viewer in ONE press, wherever the focus is.
  useEscapeKey(() => {
    window.close()
  }, { capture: true })

  // Focus root on mount so Escape works without clicking
  useEffect(() => {
    // Small delay to let content render
    const t = setTimeout(() => {
      rootRef.current?.focus()
    }, 0)
    return () => clearTimeout(t)
  }, [])

  // ── Search: highlight, count, and step through the matches ──
  const textSearch = viewMode !== 'image'
  const matches = React.useMemo(
    () => (textSearch ? findMatchingLines(shownLines, searchText) : []),
    [shownLines, searchText, textSearch]
  )
  const moreToLoad = !showingAlt && !isBinary && !allLoadedRef.current

  const scrollToLine = useCallback((line: number) => {
    const el = scrollRef.current
    if (!el) return
    const top = line * LINE_HEIGHT - Math.max(0, (el.clientHeight || 600) / 3)
    el.scrollTop = Math.max(0, top)
  }, [])

  // A new search term starts at the first match from where the view is.
  useEffect(() => {
    if (!searchText) {
      setCurrentMatch(-1)
      return
    }
    const found = findMatchingLines(shownLinesRef.current, searchText)
    const fromLine = Math.floor((scrollRef.current?.scrollTop ?? 0) / LINE_HEIGHT)
    const idx = stepMatch(found, -1, 1, fromLine)
    setCurrentMatch(idx)
    if (idx >= 0) scrollToLine(found[idx])
  }, [searchText, viewMode, scrollToLine])

  const goToMatch = useCallback(
    async (direction: 1 | -1) => {
      if (!searchText || !textSearch) return
      let found = findMatchingLines(shownLinesRef.current, searchText)
      const atEnd = currentMatch >= found.length - 1
      // Going forward past the last loaded match of a big file: read on
      // until the next match turns up or the file ends.
      if (direction === 1 && atEnd && !showingAlt && !isBinaryRef.current) {
        const before = found.length
        for (let guard = 0; guard < 4096 && !allLoadedRef.current; guard++) {
          await loadMore()
          found = findMatchingLines(linesRef.current, searchText)
          if (found.length > before) break
        }
      }
      const idx = stepMatch(found, currentMatch, direction)
      setCurrentMatch(idx)
      if (idx >= 0) scrollToLine(found[idx])
    },
    [searchText, textSearch, currentMatch, showingAlt, loadMore, scrollToLine]
  )

  // Keyboard: scrolling, search stepping, q to close.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      // Ctrl+F focuses the search box from anywhere
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      // F3 / Shift+F3: next / previous match, wherever the focus is
      if (e.key === 'F3' && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        void goToMatch(e.shiftKey ? -1 : 1)
        return
      }

      const active = document.activeElement
      const inField =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active as HTMLElement)?.isContentEditable
      // A focused button keeps Enter / Space for itself.
      if (active instanceof HTMLButtonElement && (e.key === 'Enter' || e.key === ' ')) return
      if (inField) {
        // In the search box Enter / Shift+Enter step through the matches.
        if (e.key === 'Enter' && active === searchInputRef.current) {
          e.preventDefault()
          void goToMatch(e.shiftKey ? -1 : 1)
        }
        return
      }

      // q closes, like every pager
      if (e.key.toLowerCase() === 'q' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault()
        window.close()
        return
      }

      const container = scrollRef.current
      if (!container) return

      const lineH = LINE_HEIGHT
      const vh = container.clientHeight || 600
      let delta = 0

      switch (e.key) {
        case 'ArrowDown':
          delta = lineH
          break
        case 'ArrowUp':
          delta = -lineH
          break
        case 'PageDown':
        case ' ':
          delta = vh * 0.85
          break
        case 'PageUp':
          delta = -vh * 0.85
          break
        case 'ArrowRight':
          container.scrollLeft += 40
          e.preventDefault()
          return
        case 'ArrowLeft':
          container.scrollLeft -= 40
          e.preventDefault()
          return
        case 'Home':
          container.scrollTop = 0
          e.preventDefault()
          return
        case 'End':
          container.scrollTop = container.scrollHeight
          e.preventDefault()
          return
        default:
          return
      }

      e.preventDefault()
      // stopPropagation: the content view scrolls on the same keys when it
      // has focus — one key press must move one step, not two.
      e.stopPropagation()
      container.scrollTop = Math.max(0, Math.min(
        container.scrollHeight - container.clientHeight,
        container.scrollTop + delta
      ))
    }

    // Capture phase so this runs before the focused content view's own handler.
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [goToMatch])

  const shownTotal = showingAlt ? shownLines.length : estimatedTotalLines
  const lineCount = showingAlt || allLoadedRef.current ? countLines(shownLines) : shownTotal
  const hexShown = viewMode === 'hex'
  const cappedNote =
    (hexShown || (viewMode === 'text' && isBinary)) && fileSize > RAW_VIEW_LIMIT
      ? ` | first ${formatSize(RAW_VIEW_LIMIT, sizeFormat)} shown`
      : ''
  const matchLabel = !searchText || !textSearch
    ? ''
    : matches.length === 0
      ? moreToLoad ? 'No matches yet' : 'No matches'
      : `${currentMatch >= 0 ? currentMatch + 1 : '–'} / ${matches.length.toLocaleString()}${moreToLoad ? '+' : ''}`
  const prettyPath = displayFilePath(filePath)

  return (
    <div
      ref={rootRef}
      className={styles.root}
      tabIndex={0}
    >
      {/* No top menu/toolbar at all; filename is in the window title (left-aligned) */}

      {loading ? (
        <div className={panelStyles.loading}>Loading...</div>
      ) : error ? (
        <div className={panelStyles.error}>{error}</div>
      ) : viewMode === 'image' ? (
        <div className={styles.imageStage} data-testid="viewer-image">
          {imageError ? (
            <div className={panelStyles.error}>{imageError}</div>
          ) : imageUrl ? (
            <img
              className={styles.image}
              src={imageUrl}
              alt={fileName}
              onError={() => setImageError('This file could not be shown as a picture — try Hex.')}
            />
          ) : (
            <div className={panelStyles.loading}>Loading...</div>
          )}
        </div>
      ) : showingAlt && altError ? (
        <div className={panelStyles.error}>{altError}</div>
      ) : showingAlt && altLines === null ? (
        <div className={panelStyles.loading}>Loading...</div>
      ) : (
        <FileContentView
          lines={shownLines}
          totalLines={shownTotal || undefined}
          searchText={searchText}
          showLineNumbers={true}
          lineHeight={LINE_HEIGHT}
          onNearEnd={showingAlt ? undefined : loadMore}
          scrollRef={scrollRef}
        />
      )}

      {/* Status bar with controls (search + modes) - no duplicate filename, no top bar */}
      <div className={styles.statusBar}>
        {/* rtl + bdi: one line, cut from the LEFT so the file name stays visible */}
        <span className={styles.statusPath} title={prettyPath}>
          <bdi>{prettyPath}</bdi>
        </span>
        <span className={styles.statusInfo}>
          {statusSize(fileSize, (n) => formatSize(n, sizeFormat))}
          {viewMode !== 'image' && ` | ${lineCountLabel(lineCount, !showingAlt && !allLoadedRef.current)}`}
          {isBinary ? ' | Binary' : ''}
          {cappedNote}
        </span>
        <div className={styles.statusControls}>
          {matchLabel && (
            <span className={styles.matchCount} data-testid="viewer-match-count">
              {matchLabel}
            </span>
          )}
          <input
            ref={searchInputRef}
            data-search-input
            placeholder="Search (Ctrl+F)"
            title="Enter / F3: next match · Shift+Enter / Shift+F3: previous"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            className={styles.searchInput}
            disabled={!textSearch}
          />
          {imageMime && (
            <button
              onClick={() => setViewMode('image')}
              className={`${styles.modeBtn} ${viewMode === 'image' ? styles.modeBtnActive : ''}`}
              aria-pressed={viewMode === 'image'}
            >
              Image
            </button>
          )}
          <button
            onClick={() => setViewMode('text')}
            className={`${styles.modeBtn} ${viewMode === 'text' ? styles.modeBtnActive : ''}`}
            aria-pressed={viewMode === 'text'}
          >
            Text
          </button>
          <button
            onClick={() => setViewMode('hex')}
            className={`${styles.modeBtn} ${viewMode === 'hex' ? styles.modeBtnActive : ''}`}
            aria-pressed={viewMode === 'hex'}
          >
            Hex
          </button>
          <span className={styles.statusHint}>Esc close</span>
        </div>
      </div>
    </div>
  )
}
