/**
 * The F4 editor's text engine: CodeMirror 6 set up to behave like the plain
 * text area it replaced (tabs, undo, wrap, theme colours), but fast on
 * multi-megabyte files — it keeps the text in a tree and draws only the
 * lines on screen. The pure pieces live here so they can be tested without
 * a window.
 */
import { EditorSelection, EditorState, Compartment, type Extension, type StateCommand, type Text } from '@codemirror/state'
import { EditorView, highlightSpecialChars, keymap, type ViewUpdate } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { SearchCursor } from '@codemirror/search'

/**
 * The file's own line break, kept exactly on save. CodeMirror would
 * otherwise split on any of \r\n, \r and \n and write \n everywhere.
 */
export function detectLineSeparator(text: string): '\n' | '\r\n' | '\r' {
  if (!text.includes('\r')) return '\n'
  if (text.includes('\r\n')) return '\r\n'
  return text.includes('\n') ? '\n' : '\r'
}

/** Lines in the file, not counting the empty "line" after a final newline. */
export function docLineCount(doc: Text): number {
  if (doc.length === 0) return 0
  return doc.line(doc.lines).length === 0 ? doc.lines - 1 : doc.lines
}

/** 1-based line and column of the caret; columns count characters, not UTF-16 units. */
export function caretPosition(state: EditorState): { line: number; col: number } {
  const head = state.selection.main.head
  const line = state.doc.lineAt(head)
  let col = 1
  const text = line.text
  for (let i = 0, end = head - line.from; i < end; i++) {
    const c = text.charCodeAt(i)
    if (c < 0xdc00 || c > 0xdfff) col++
  }
  return { line: line.number, col }
}

/** Start offset of 1-based line `n`, clamped to the file. */
export function lineStart(doc: Text, n: number): number {
  return doc.line(Math.min(Math.max(1, n), doc.lines)).from
}

/** Every case-insensitive match of `needle`, in order, not overlapping. */
export function findAll(doc: Text, needle: string): Array<{ from: number; to: number }> {
  if (!needle) return []
  const out: Array<{ from: number; to: number }> = []
  const cursor = new SearchCursor(doc, needle, 0, doc.length, (s) => s.toLowerCase())
  for (let r = cursor.next(); !r.done; r = cursor.next()) out.push({ from: r.value.from, to: r.value.to })
  return out
}

/**
 * Tab / Shift+Tab. With no selection or one inside a single line, Tab types a
 * tab. With several lines selected, Tab puts a tab before each non-empty
 * line and Shift+Tab takes one tab (or up to four spaces) off each; the
 * whole block stays selected. Shift+Tab on one line outdents that line.
 * Each indent / outdent is its own undo step.
 */
function tabCommand(outdent: boolean): StateCommand {
  return ({ state, dispatch }) => {
    const sel = state.selection.main
    const doc = state.doc
    const first = doc.lineAt(sel.from)
    // A selection ending at the very start of a line does not take that line.
    const endPos = sel.to > sel.from && doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to
    const last = doc.lineAt(Math.max(sel.from, endPos))
    if (!outdent && first.number === doc.lineAt(sel.to).number) {
      dispatch(state.update(state.replaceSelection('\t'), { scrollIntoView: true, userEvent: 'input.type' }))
      return true
    }
    const changes: Array<{ from: number; to?: number; insert?: string }> = []
    for (let n = first.number; n <= last.number; n++) {
      const line = doc.line(n)
      if (!outdent) {
        if (line.length > 0) changes.push({ from: line.from, insert: '\t' })
      } else {
        const cut = line.text.startsWith('\t') ? 1 : (/^ {1,4}/.exec(line.text)?.[0].length ?? 0)
        if (cut) changes.push({ from: line.from, to: line.from + cut })
      }
    }
    if (changes.length === 0) return true
    const set = state.changes(changes)
    dispatch(
      state.update({
        changes: set,
        selection: EditorSelection.single(set.mapPos(first.from, -1), set.mapPos(last.to, 1)),
        scrollIntoView: true,
        userEvent: outdent ? 'input.outdent' : 'input.indent'
      })
    )
    return true
  }
}
export const indentOrTab = tabCommand(false)
export const outdentLines = tabCommand(true)

const theme = EditorView.theme({
  '&': {
    flex: '1',
    minHeight: '0',
    background: 'var(--bg-panel)',
    color: 'var(--text-primary)',
    fontSize: 'var(--font-size)'
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-family)', lineHeight: '1.5' },
  '.cm-content': { padding: 'var(--space-4) 0', caretColor: 'var(--text-primary)' },
  '.cm-line': { padding: '0 var(--space-5)' },
  '.cm-cursor': { borderLeftColor: 'var(--text-primary)' }
})

/** Line wrapping, switched at run time by the Wrap button / Alt+Z. */
export const wrapCompartment = new Compartment()
export const wrapExtension = (on: boolean): Extension => [
  on ? EditorView.lineWrapping : [],
  EditorView.editorAttributes.of({ 'data-wrap': on ? 'on' : 'off' })
]

export function editorExtensions(opts: { text: string; wrap: boolean; onUpdate: (u: ViewUpdate) => void }): Extension {
  return [
    EditorState.lineSeparator.of(detectLineSeparator(opts.text)),
    EditorState.tabSize.of(4),
    history(),
    highlightSpecialChars(),
    keymap.of([
      { key: 'Tab', run: indentOrTab, shift: outdentLines },
      ...historyKeymap,
      ...defaultKeymap
    ]),
    wrapCompartment.of(wrapExtension(opts.wrap)),
    EditorView.contentAttributes.of({ 'aria-label': 'File text', tabindex: '0' }),
    EditorView.editorAttributes.of({ 'data-testid': 'editor-text' }),
    theme,
    EditorView.updateListener.of(opts.onUpdate)
  ]
}
