import React, { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { formatSize } from '../utils/format'
import { useSizeFormat } from '../stores/settings-store'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { parseEditorPath, resolveEditorSaveTarget } from '../utils/editor-path'
import { friendlyError } from '../utils/friendly-error'
import { displayFilePath, lineCountLabel, statusSize } from './page-utils'
import { useWordWrap } from '../hooks/useWordWrap'
import { GoToLine } from '../components/GoToLine'
import { findAll, lineColAt, offsetOfLine, scrollTextareaTo } from '../utils/textarea-scroll'
import viewerStyles from '../styles/viewer.module.css'

interface EditorPageProps {
  filePath: string
  fileName: string
}

export function EditorPage({ filePath, fileName }: EditorPageProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  const [content, setContent] = useState('')
  const [originalContent, setOriginalContent] = useState('')
  const originalContentRef = useRef('')
  originalContentRef.current = originalContent
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const [modified, setModified] = useState(false)
  const [fileSize, setFileSize] = useState(0)
  const [confirmClose, setConfirmClose] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [wrap, , toggleWrap] = useWordWrap()
  const [caret, setCaret] = useState({ line: 1, col: 1 })
  const [gotoOpen, setGotoOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findNote, setFindNote] = useState<string | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  // Select, keyup and click all report the caret: measure once per frame.
  const caretFrame = useRef(0)
  const updateCaret = useCallback(() => {
    if (caretFrame.current) return
    caretFrame.current = requestAnimationFrame(() => {
      caretFrame.current = 0
      const ta = textareaRef.current
      if (ta) setCaret(lineColAt(ta.value, ta.selectionEnd))
    })
  }, [])
  // Latest values for the window-level listeners (close guard, Ctrl+S).
  const modifiedRef = useRef(false)
  modifiedRef.current = modified
  /** Set once the user chose to close (saved, or "Don't save"): the guard lets go. */
  const allowCloseRef = useRef(false)

  // The window title is the file being edited, not the app name.
  useEffect(() => {
    if (fileName) document.title = modified ? `${fileName} *` : fileName
  }, [fileName, modified])

  useEffect(() => {
    async function loadFile(): Promise<void> {
      setLoading(true)
      setLoadError(null)
      try {
        // Always plugin-scoped (plain paths → local-filesystem)
        const { pluginId, entryId } = parseEditorPath(filePath)
        const maxEditBytes = 10 * 1024 * 1024

        const probe = await window.api.util.readEntryContent(pluginId, entryId, 0, 1)
        let size = probe.totalSize || 0
        if (size > maxEditBytes) {
          setFileSize(size)
          setLoadError('File too large for editor (>10MB). Use F3 viewer instead.')
          setLoading(false)
          return
        }
        const res = await window.api.util.readEntryContent(
          pluginId,
          entryId,
          0,
          size > 0 ? size : maxEditBytes
        )
        size = res.totalSize || size
        setFileSize(size)
        if (res.error) {
          setLoadError(friendlyError(res.error))
        } else if (res.isBinary) {
          setLoadError('Cannot edit binary files. Use F3 viewer instead.')
        } else {
          const text = typeof res.data === 'string' ? res.data : ''
          setContent(text)
          setOriginalContent(text)
        }
      } catch (err) {
        setLoadError(friendlyError(err))
      }
      setLoading(false)
    }
    loadFile()
  }, [filePath])

  const handleSave = useCallback(async (): Promise<boolean> => {
    setSaving(true)
    setSaveMessage(null)

    const target = resolveEditorSaveTarget(filePath)
    if ('error' in target) {
      setSaveMessage(target.error)
      setSaving(false)
      return false
    }
    let saved = false

    try {
      const result = await window.api.util.saveEntryContent(
        target.pluginId,
        target.entryId,
        content
      )
      if (result.success) {
        setOriginalContent(content)
        setModified(false)
        setFileSize(
          typeof result.bytesWritten === 'number'
            ? result.bytesWritten
            : new TextEncoder().encode(content).length
        )
        setSaveMessage('Saved')
        window.setTimeout(() => setSaveMessage(null), 2000)
        saved = true
        modifiedRef.current = false
        // Panels showing this file's archive have no folder watcher to tell
        // them: say so explicitly, or they keep the old size until Ctrl+R.
        window.api.util.notifyEntrySaved?.(target.pluginId, target.entryId)
      } else {
        setSaveMessage(friendlyError(result.error || 'Save failed'))
      }
    } catch (err) {
      setSaveMessage(friendlyError(err))
    }
    setSaving(false)
    return saved
  }, [filePath, content])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setContent(e.target.value)
    setModified(e.target.value !== originalContent)
    setSaveMessage(null)
  }, [originalContent])

  const rootRef = useRef<HTMLDivElement>(null)

  const closeNow = useCallback(() => {
    allowCloseRef.current = true
    window.close()
  }, [])

  const cancelClose = useCallback(() => {
    setConfirmClose(false)
    // Back to typing: without this the text area stays unfocused and both
    // typing and Ctrl+S silently did nothing.
    window.setTimeout(() => textareaRef.current?.focus(), 0)
  }, [])

  const saveAndClose = useCallback(async () => {
    if (await handleSave()) closeNow()
    else setConfirmClose(false) // the status bar shows why it could not be saved
  }, [handleSave, closeNow])

  // Esc — ONE press: closes a clean file, asks about a modified one, and
  // cancels the question when it is already showing.
  // The Find / Go-to-line boxes take the first Esc for themselves.
  useEscapeKey(() => {
    if (confirmClose) cancelClose()
    else if (gotoOpen || findOpen) {
      setGotoOpen(false)
      setFindOpen(false)
      setFindNote(null)
      window.setTimeout(() => textareaRef.current?.focus(), 0)
    } else if (modified) setConfirmClose(true)
    else closeNow()
  })

  /** Select [start, end) in the text and bring it into view. */
  const revealRange = useCallback((start: number, end: number) => {
    const ta = textareaRef.current
    if (!ta) return
    ta.focus()
    ta.setSelectionRange(start, end)
    scrollTextareaTo(ta, start)
    setCaret(lineColAt(ta.value, end))
  }, [])

  /** F3 / Enter in the Find box: next (or previous) match after the caret. */
  const findNext = useCallback(
    (direction: 1 | -1) => {
      const ta = textareaRef.current
      if (!ta || !findText) {
        flushSync(() => setFindOpen(true))
        findInputRef.current?.focus()
        return
      }
      const hits = findAll(ta.value, findText)
      if (hits.length === 0) {
        setFindNote('No matches')
        return
      }
      let idx: number
      if (direction === 1) {
        idx = hits.findIndex((h) => h >= ta.selectionEnd)
        if (idx < 0) idx = 0
      } else {
        idx = -1
        for (let i = hits.length - 1; i >= 0; i--) {
          if (hits[i] < ta.selectionStart) {
            idx = i
            break
          }
        }
        if (idx < 0) idx = hits.length - 1
      }
      setFindNote(`${idx + 1} / ${hits.length}`)
      revealRange(hits[idx], hits[idx] + findText.length)
    },
    [findText, revealRange]
  )

  // Ctrl+F find, F3 / Shift+F3 next / previous, Ctrl+G go to line,
  // Alt+Z wrap long lines — wherever the focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (loading || loadError || confirmClose) return
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === 'f') {
        e.preventDefault()
        const ta = textareaRef.current
        const picked = ta ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : ''
        // Rendered and focused NOW: keys typed right after Ctrl+F must land
        // in the Find box, never in the document.
        flushSync(() => {
          if (picked && !picked.includes('\n')) setFindText(picked)
          setFindOpen(true)
          setGotoOpen(false)
        })
        findInputRef.current?.focus()
        findInputRef.current?.select()
      } else if (e.key === 'F3' && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        findNext(e.shiftKey ? -1 : 1)
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === 'g') {
        e.preventDefault()
        flushSync(() => {
          setFindOpen(false)
          setGotoOpen(true)
        })
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && k === 'z') {
        e.preventDefault()
        toggleWrap()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [loading, loadError, confirmClose, findNext, toggleWrap])

  // Wrapping on / off keeps the caret in view.
  useEffect(() => {
    const ta = textareaRef.current
    if (ta && document.activeElement === ta) scrollTextareaTo(ta, ta.selectionEnd)
  }, [wrap])

  // Closing the window any other way (title-bar button, Alt+F4, the window
  // manager) must not throw unsaved text away: refuse the close and ask.
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent): void => {
      if (allowCloseRef.current || !modifiedRef.current) return
      e.preventDefault()
      e.returnValue = false
      setConfirmClose(true)
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [])

  // Ctrl+S saves wherever the focus is — the text, a button, the question
  // dialog — not only while the text area happens to have it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      e.stopPropagation()
      if (loadError || loading) return
      if (confirmClose) void saveAndClose()
      else if (modifiedRef.current) void handleSave()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [handleSave, saveAndClose, confirmClose, loadError, loading])

  useEffect(() => {
    const t = setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus()
      } else {
        rootRef.current?.focus()
      }
    }, 0)
    return () => clearTimeout(t)
  }, [])

  /**
   * Tab inserts a tab; with several lines selected, Tab / Shift+Tab indent or
   * outdent them. Edits go through insertText so Ctrl+Z undoes them (setting
   * the value from React wiped the undo history and the selected text).
   */
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return
    e.preventDefault()
    const ta = e.currentTarget
    const { selectionStart: a, selectionEnd: b, value } = ta
    const multiLine = value.slice(a, b).includes('\n')
    if (!multiLine && !e.shiftKey) {
      document.execCommand('insertText', false, '\t')
      return
    }
    const lineStart = value.lastIndexOf('\n', a - 1) + 1
    // A selection ending at the very start of a line does not take that line.
    const blockEnd = b > a && value[b - 1] === '\n' ? b - 1 : b
    const lineEndIdx = value.indexOf('\n', blockEnd)
    const lineEnd = lineEndIdx < 0 ? value.length : lineEndIdx
    const block = value.slice(lineStart, lineEnd)
    const next = block
      .split('\n')
      .map((l) =>
        e.shiftKey ? (l.startsWith('\t') ? l.slice(1) : l.replace(/^ {1,4}/, '')) : l.length > 0 ? '\t' + l : l
      )
      .join('\n')
    if (next === block) return
    ta.setSelectionRange(lineStart, lineEnd)
    document.execCommand('insertText', false, next)
    ta.setSelectionRange(lineStart, lineStart + next.length)
  }, [])

  // The text area is NOT controlled: React would rewrite all of its text on
  // every key press (about a second per key in a 4 MB file). It gets the
  // file's text once, when it appears; after that the user's typing is the
  // only thing that changes it, and `content` follows it.
  useLayoutEffect(() => {
    const ta = textareaRef.current
    if (ta && !loading && !loadError) ta.value = originalContentRef.current
  }, [loading, loadError])

  // Counting lines walks the whole text: once per change, not per render.
  const lineCount = React.useMemo(() => {
    if (loadError || content.length === 0) return 0
    let n = 1
    for (let i = content.indexOf('\n'); i >= 0; i = content.indexOf('\n', i + 1)) n++
    return content.endsWith('\n') ? n - 1 : n
  }, [content, loadError])
  const displayPath = displayFilePath(filePath)

  return (
    <div ref={rootRef} className="appShell" style={{ background: 'var(--bg-primary)' }}>
      {confirmClose && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--overlay-bg)',
            backdropFilter: 'blur(2px)'
          }}
          data-testid="editor-close-confirm"
        >
          <div
            style={{
              background: 'var(--bg-panel)',
              border: 'var(--border-width) solid var(--border-color)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-dialog)',
              padding: 'var(--space-7)',
              width: 400,
              textAlign: 'center'
            }}
          >
            <div style={{ fontSize: 'var(--font-size-ui)', color: 'var(--text-primary)', marginBottom: 6 }}>
              Unsaved changes
            </div>
            <div style={{ fontSize: 'var(--font-size-small)', color: 'var(--text-secondary)', marginBottom: 'var(--space-6)' }}>
              Save the changes to {fileName || 'this file'} before closing?
            </div>
            <div style={{ display: 'flex', gap: 'var(--space-3)', justifyContent: 'center' }}>
              <button
                autoFocus
                onClick={() => void saveAndClose()}
                style={{
                  height: 28,
                  padding: '0 var(--space-5)',
                  background: 'var(--accent)',
                  color: 'var(--text-on-accent)',
                  border: 'none',
                  borderRadius: 'var(--radius-xs)',
                  cursor: 'pointer'
                }}
              >
                Save (Ctrl+S)
              </button>
              <button
                onClick={cancelClose}
                style={{
                  height: 28,
                  padding: '0 var(--space-5)',
                  background: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  border: 'var(--border-width) solid var(--border-color)',
                  borderRadius: 'var(--radius-xs)',
                  cursor: 'pointer'
                }}
              >
                Cancel (Esc)
              </button>
              <button
                onClick={closeNow}
                style={{
                  height: 28,
                  padding: '0 var(--space-5)',
                  background: 'var(--danger)',
                  color: 'var(--text-on-accent)',
                  border: 'none',
                  borderRadius: 'var(--radius-xs)',
                  cursor: 'pointer'
                }}
              >
                Don’t save
              </button>
            </div>
          </div>
        </div>
      )}
      {loading ? (
        <div className="panelSlot" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
          Loading...
        </div>
      ) : loadError ? (
        <div className="panelSlot" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', color: 'var(--danger)', padding: 'var(--space-6)', textAlign: 'center' }}>
          {loadError}
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onSelect={updateCaret}
          onKeyUp={updateCaret}
          onClick={updateCaret}
          wrap={wrap ? 'soft' : 'off'}
          data-wrap={wrap ? 'on' : 'off'}
          autoFocus
          spellCheck={false}
          style={{
            flex: 1,
            resize: 'none',
            background: 'var(--bg-panel)',
            color: 'var(--text-primary)',
            border: 'none',
            padding: 'var(--space-4) var(--space-5)',
            fontFamily: 'var(--font-family)',
            fontSize: 'var(--font-size)',
            lineHeight: 1.5,
            outline: 'none',
            tabSize: 4,
            whiteSpace: wrap ? 'pre-wrap' : 'pre',
            overflowWrap: wrap ? 'anywhere' : 'normal',
            overflowX: wrap ? 'hidden' : 'auto'
          }}
        />
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-5)',
          height: 'var(--statusbar-height)',
          padding: '0 var(--space-5)',
          background: 'var(--bg-secondary)',
          borderTop: 'var(--border-width) solid var(--border-subtle)',
          fontSize: 'var(--font-size-tiny)',
          fontFamily: 'var(--font-ui)',
          color: 'var(--text-muted)',
          flexShrink: 0
        }}
      >
        {/* rtl + bdi: cut from the LEFT so the file name stays visible */}
        <span
          title={displayPath}
          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0, direction: 'rtl', textAlign: 'left' }}
        >
          <bdi>{displayPath}</bdi>
        </span>
        <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
          {statusSize(fileSize, (n) => formatSize(n, sizeFormat))}
          {loadError ? '' : ` | ${lineCountLabel(lineCount)}`}
          {loadError ? '' : ` | Ln ${caret.line}, Col ${caret.col}`}
          {modified ? ' | modified' : ''}
          {saveMessage ? (
            <span style={{ color: saveMessage === 'Saved' ? 'var(--success)' : 'var(--danger)', marginLeft: 8 }}>
              {saveMessage}
            </span>
          ) : null}
        </span>
        {gotoOpen && !loadError && (
          <GoToLine
            maxLine={Math.max(1, lineCount)}
            onGo={(n) => {
              setGotoOpen(false)
              const off = offsetOfLine(content, n)
              revealRange(off, off)
            }}
            onClose={() => setGotoOpen(false)}
          />
        )}
        {findOpen && !loadError && (
          <span className={viewerStyles.goToLine} data-testid="editor-find">
            {findNote && <span className={viewerStyles.matchCount}>{findNote}</span>}
            <input
              ref={findInputRef}
              className={viewerStyles.searchInput}
              placeholder="Find"
              title="Enter: find · F3 / Shift+F3: next / previous · Esc: close"
              value={findText}
              onChange={(e) => {
                setFindText(e.target.value)
                setFindNote(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  // The match is selected in the text (focus moves there so
                  // it shows); F3 finds the next one, Ctrl+F comes back here.
                  findNext(e.shiftKey ? -1 : 1)
                }
              }}
              aria-label="Find in file"
            />
          </span>
        )}
        {!loadError && (
          <button
            onClick={toggleWrap}
            className={`${viewerStyles.modeBtn} ${viewerStyles.modeBtnToggle}`}
            aria-pressed={wrap}
            title="Wrap long lines (Alt+Z)"
            data-testid="editor-wrap"
            style={{ height: 24 }}
          >
            Wrap
          </button>
        )}
        <button
          onClick={() => void handleSave()}
          disabled={!modified || saving || !!loadError}
          style={{
            height: 24,
            padding: '0 var(--space-3)',
            background: modified ? 'var(--accent)' : 'var(--bg-tertiary)',
            color: modified ? 'var(--text-on-accent)' : 'var(--text-muted)',
            border: 'var(--border-width) solid var(--border-color)',
            borderRadius: 'var(--radius-xs)',
            fontSize: 'var(--font-size-tiny)',
            fontFamily: 'var(--font-ui)',
            cursor: modified ? 'pointer' : 'default',
            flexShrink: 0
          }}
        >
          {saving ? 'Saving...' : 'Save (Ctrl+S)'}
        </button>
        <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>Ctrl+F find · Ctrl+G go to · Esc close</span>
      </div>
    </div>
  )
}
