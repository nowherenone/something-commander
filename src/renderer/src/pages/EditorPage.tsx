import React, { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { EditorSelection, EditorState, type Text } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import { formatSize } from '../utils/format'
import { useSizeFormat } from '../stores/settings-store'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { parseEditorPath, resolveEditorSaveTarget } from '../utils/editor-path'
import { friendlyError } from '../utils/friendly-error'
import { displayFilePath, lineCountLabel, statusSize } from './page-utils'
import { useWordWrap } from '../hooks/useWordWrap'
import { GoToLine } from '../components/GoToLine'
import {
  caretPosition,
  docLineCount,
  editorExtensions,
  findAll,
  lineStart,
  wrapCompartment,
  wrapExtension
} from '../utils/code-editor'
import viewerStyles from '../styles/viewer.module.css'

interface EditorPageProps {
  filePath: string
  fileName: string
}

export function EditorPage({ filePath, fileName }: EditorPageProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  /** The file's text as loaded; handed to the editor once, when it appears. */
  const initialTextRef = useRef('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)
  const [modified, setModified] = useState(false)
  const [fileSize, setFileSize] = useState(0)
  const [lineCount, setLineCount] = useState(0)
  const [confirmClose, setConfirmClose] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  /** The text as last saved (or loaded): "modified" means the text differs from it. */
  const savedDocRef = useRef<Text | null>(null)
  const [wrap, , toggleWrap] = useWordWrap()
  const wrapRef = useRef(wrap)
  wrapRef.current = wrap
  const [caret, setCaret] = useState({ line: 1, col: 1 })
  const [gotoOpen, setGotoOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findNote, setFindNote] = useState<string | null>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  // Latest values for the window-level listeners (close guard, Ctrl+S).
  const modifiedRef = useRef(false)
  modifiedRef.current = modified
  /** Set once the user chose to close (saved, or "Don't save"): the guard lets go. */
  const allowCloseRef = useRef(false)

  const focusText = useCallback(() => viewRef.current?.focus(), [])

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
          initialTextRef.current = typeof res.data === 'string' ? res.data : ''
        }
      } catch (err) {
        setLoadError(friendlyError(err))
      }
      setLoading(false)
    }
    loadFile()
  }, [filePath])

  // Every edit / caret move: the status bar and the "modified" mark follow.
  // Comparing with the saved text is cheap — the two share most of their tree.
  const onUpdate = useCallback((u: ViewUpdate) => {
    if (u.docChanged) {
      const saved = savedDocRef.current
      setModified(!saved || !u.state.doc.eq(saved))
      setLineCount(docLineCount(u.state.doc))
      setSaveMessage(null)
    }
    if (u.docChanged || u.selectionSet) setCaret(caretPosition(u.state))
  }, [])

  // The editor is made once, when the text has loaded; after that the user's
  // typing is the only thing that changes it (React never rewrites the text).
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || loading || loadError) return
    const text = initialTextRef.current
    const state = EditorState.create({
      doc: text,
      extensions: editorExtensions({ text, wrap: wrapRef.current, onUpdate })
    })
    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    savedDocRef.current = state.doc
    setLineCount(docLineCount(state.doc))
    setCaret(caretPosition(state))
    view.focus()
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [loading, loadError, onUpdate])

  // Wrapping on / off keeps the caret in view.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: [wrapCompartment.reconfigure(wrapExtension(wrap)), EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' })]
    })
  }, [wrap])

  const handleSave = useCallback(async (): Promise<boolean> => {
    const view = viewRef.current
    if (!view) return false
    setSaving(true)
    setSaveMessage(null)

    const target = resolveEditorSaveTarget(filePath)
    if ('error' in target) {
      setSaveMessage(target.error)
      setSaving(false)
      return false
    }
    let saved = false
    const doc = view.state.doc
    // sliceDoc joins lines with the file's own line break.
    const content = view.state.sliceDoc()

    try {
      const result = await window.api.util.saveEntryContent(
        target.pluginId,
        target.entryId,
        content
      )
      if (result.success) {
        savedDocRef.current = doc
        // Typing while the save was on its way is still unsaved.
        const still = !(viewRef.current?.state.doc ?? doc).eq(doc)
        setModified(still)
        modifiedRef.current = still
        setFileSize(
          typeof result.bytesWritten === 'number'
            ? result.bytesWritten
            : new TextEncoder().encode(content).length
        )
        setSaveMessage('Saved')
        window.setTimeout(() => setSaveMessage(null), 2000)
        saved = true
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
  }, [filePath])

  const rootRef = useRef<HTMLDivElement>(null)

  const closeNow = useCallback(() => {
    allowCloseRef.current = true
    window.close()
  }, [])

  const cancelClose = useCallback(() => {
    setConfirmClose(false)
    // Back to typing: without this the text stays unfocused and both
    // typing and Ctrl+S silently did nothing.
    window.setTimeout(focusText, 0)
  }, [focusText])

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
      window.setTimeout(focusText, 0)
    } else if (modified) setConfirmClose(true)
    else closeNow()
  })

  /** Select [from, to) in the text, bring it into view and type there next. */
  const revealRange = useCallback((from: number, to: number) => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center', x: 'center' })
    })
    view.focus()
  }, [])

  /** F3 / Enter in the Find box: next (or previous) match after the caret. */
  const findNext = useCallback(
    (direction: 1 | -1) => {
      const view = viewRef.current
      if (!view || !findText) {
        flushSync(() => setFindOpen(true))
        findInputRef.current?.focus()
        return
      }
      const hits = findAll(view.state.doc, findText)
      if (hits.length === 0) {
        setFindNote('No matches')
        return
      }
      const sel = view.state.selection.main
      let idx: number
      if (direction === 1) {
        idx = hits.findIndex((h) => h.from >= sel.to)
        if (idx < 0) idx = 0
      } else {
        idx = -1
        for (let i = hits.length - 1; i >= 0; i--) {
          if (hits[i].from < sel.from) {
            idx = i
            break
          }
        }
        if (idx < 0) idx = hits.length - 1
      }
      setFindNote(`${idx + 1} / ${hits.length}`)
      revealRange(hits[idx].from, hits[idx].to)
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
        const state = viewRef.current?.state
        const picked = state ? state.sliceDoc(state.selection.main.from, state.selection.main.to) : ''
        // Rendered and focused NOW: keys typed right after Ctrl+F must land
        // in the Find box, never in the document.
        flushSync(() => {
          if (picked && !/[\r\n]/.test(picked)) setFindText(picked)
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
  // dialog — not only while the text happens to have it.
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
      if (viewRef.current) viewRef.current.focus()
      else rootRef.current?.focus()
    }, 0)
    return () => clearTimeout(t)
  }, [])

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
        <div ref={hostRef} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }} />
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
              const view = viewRef.current
              if (view) {
                const off = lineStart(view.state.doc, n)
                revealRange(off, off)
              }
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
