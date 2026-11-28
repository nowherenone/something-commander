import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useAppStore } from '../../stores/app-store'
import { usePanelStore } from '../../stores/panel-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useOverlayStore } from '../../stores/overlay-store'
import { useCommandLineStore, insertIntoCommandLine } from '../../stores/command-line-store'
import { parseCd, resolveCdTarget } from '../../utils/command-line'
import { showToast } from './Toast'
import styles from '../../styles/commandline.module.css'

const OUTPUT_OVERLAY_ID = 'command-output'

/**
 * Total Commander-style command line. It does not need to be clicked: typing
 * in a file panel lands here (see useKeyboard), Ctrl+Enter / Ctrl+Shift+Enter
 * add the cursor file's name / path and Ctrl+P the panel's directory. While
 * the line is empty the arrows still drive the file list; Tab, the function
 * keys and paging always do.
 */
export function CommandLine(): React.JSX.Element {
  const command = useCommandLineStore((s) => s.text)
  const setCommand = useCommandLineStore((s) => s.setText)
  const focusRequest = useCommandLineStore((s) => s.focusRequest)
  const history = useCommandLineStore((s) => s.history)
  const [historyIndex, setHistoryIndex] = useState(-1)
  const output = useCommandLineStore((s) => s.output)
  const setOutput = useCommandLineStore((s) => s.setOutput)
  // What was being typed before history recall started (restored at the bottom).
  const draftRef = useRef('')
  const [isRunning, setIsRunning] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const activePanel = useAppStore((s) => s.activePanel)
  const panelSlice = usePanelStore((s) => s[activePanel])
  const refresh = usePanelStore((s) => s.refresh)
  const activeTabId = panelSlice.activeTabId
  const tab = panelSlice.tabs.find((t) => t.id === activeTabId) || panelSlice.tabs[0]
  const cwd = tab?.locationDisplay || ''
  const isLocal = tab?.pluginId === 'local-filesystem'

  // Focus on request (typing/inserting from a panel), caret at the end.
  useEffect(() => {
    if (focusRequest === 0) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [focusRequest])

  const closeOutput = useCallback(() => {
    setOutput(null)
    const s = useCommandLineStore.getState()
    if (s.text === '' && document.activeElement !== inputRef.current) s.dismiss()
  }, [setOutput])

  // Esc from the file panels closes the output, like any other overlay.
  useEffect(() => {
    if (!output) return
    const overlays = useOverlayStore.getState()
    overlays.push({ id: OUTPUT_OVERLAY_ID, onEscape: closeOutput })
    return () => {
      useOverlayStore.setState((s) => ({
        overlays: s.overlays.filter((o) => o.id !== OUTPUT_OVERLAY_ID)
      }))
    }
  }, [output, closeOutput])

  /** Give the keyboard back to the file panels. */
  const leave = useCallback(() => inputRef.current?.blur(), [])

  const changeDirectory = useCallback(
    async (arg: string) => {
      if (!isLocal) {
        showToast('cd works in local folders only')
        return
      }
      if (arg === '-') {
        await usePanelStore.getState().goBack(activePanel)
        return
      }
      const home = await window.api.util.getHomeDir().catch(() => '')
      const target = resolveCdTarget(cwd, arg, home)
      if (!(await window.api.plugins.exists('local-filesystem', target).catch(() => false))) {
        showToast(`No such folder: ${arg}`, { variant: 'error' })
        return
      }
      await usePanelStore.getState().navigate(activePanel, target)
    },
    [activePanel, cwd, isLocal]
  )

  const runCommand = useCallback(
    async (cmd: string) => {
      if (!cmd.trim()) return
      // A shell needs a real directory: not the drives list, not a remote panel.
      if (!isLocal || !tab?.locationId) {
        showToast('Open a local folder to run commands')
        return
      }
      const store = useCommandLineStore.getState()
      store.remember(cmd.trim())
      setHistoryIndex(-1)

      // `cd` moves the panel — a child shell's directory change would be lost.
      const cdArg = parseCd(cmd)
      if (cdArg !== null) {
        store.dismiss()
        leave()
        await changeDirectory(cdArg)
        return
      }

      setIsRunning(true)
      let shown = false
      try {
        // Settings ▸ Behavior ▸ Shell — honored here (main falls back to the
        // platform default when the override is blank).
        const shellOverride = useSettingsStore.getState().shell.trim() || undefined
        const result = await window.api.util.runCommand(cmd, cwd, shellOverride)
        const text = (result.stdout + result.stderr).trim()
        if (text) {
          setOutput({ text, isError: result.code !== 0 })
          shown = true
        } else if (result.code !== 0) {
          showToast(`Command exited with code ${result.code}`)
        }
      } catch (err) {
        setOutput({ text: String(err), isError: true })
        shown = true
      }

      setIsRunning(false)
      // The line empties and the panels get the keyboard back; the bar stays
      // up while there is output to read.
      if (shown) store.setText('')
      else store.dismiss()
      // Refresh panels after command
      void refresh('left').catch(() => {})
      void refresh('right').catch(() => {})
    },
    [cwd, refresh, changeDirectory, leave, isLocal, tab?.locationId, setOutput]
  )

  /** Step through history (1 = older, -1 = newer); the half-typed line is kept at the bottom. */
  const recall = useCallback(
    (direction: 1 | -1) => {
      if (history.length === 0) return
      if (historyIndex === -1) draftRef.current = command
      const next = Math.max(-1, Math.min(historyIndex + direction, history.length - 1))
      if (next === historyIndex) return
      setHistoryIndex(next)
      setCommand(next === -1 ? draftRef.current : history[next])
    },
    [history, historyIndex, command, setCommand]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (mod) insertIntoCommandLine(e.shiftKey ? 'path' : 'name')
        else void runCommand(command)
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        insertIntoCommandLine('dir')
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        recall(1)
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const up = e.key === 'ArrowUp'
        e.preventDefault()
        e.stopPropagation()
        if (mod) {
          recall(up ? 1 : -1) // Ctrl+Up / Ctrl+Down: command history
        } else {
          // Like Total Commander: the arrows always drive the file list and
          // the typed text stays — type, pick a file, Ctrl+Enter.
          const t = usePanelStore.getState().getActiveTab(activePanel)
          usePanelStore.getState().setCursor(activePanel, t.cursorIndex + (up ? -1 : 1))
        }
      } else if (e.key === 'Tab') {
        e.preventDefault()
        e.stopPropagation()
        leave()
        useAppStore.getState().toggleActivePanel()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setHistoryIndex(-1)
        // First Esc clears the line; with an empty line it closes the output.
        if (command === '' && output) setOutput(null)
        useCommandLineStore.getState().dismiss()
        leave()
      }
    },
    [command, output, runCommand, recall, leave, activePanel, setOutput]
  )

  const handleBlur = useCallback(() => {
    const s = useCommandLineStore.getState()
    if (s.text === '' && !output && !isRunning) s.dismiss()
  }, [output, isRunning])

  // Short display of cwd
  const shortCwd = cwd.length > 30 ? '...' + cwd.slice(-27) : cwd

  return (
    <>
      <div className={styles.commandLine}>
        {output && (
          <div
            className={styles.outputDrawer}
            role="region"
            aria-label="Command output"
            data-error={output.isError ? 'true' : undefined}
          >
            <div className={styles.outputHeader}>
              <span className={styles.outputTitle}>Output</span>
              {output.isError && <span className={styles.outputStatus}>Failed</span>}
              <span className={styles.outputHint}>Esc to close</span>
              <button
                type="button"
                className={styles.closeOutput}
                onClick={closeOutput}
                aria-label="Close command output"
                title="Close (Esc)"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <path
                    d="M1.5 1.5l7 7M8.5 1.5l-7 7"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
            <pre className={`${styles.output} ${output.isError ? styles.outputError : ''}`}>
              {output.text}
            </pre>
          </div>
        )}
        <span className={styles.prompt} title={cwd}>
          {shortCwd}&gt;
        </span>
        <input
          ref={inputRef}
          data-command-line=""
          className={styles.input}
          value={command}
          onChange={(e) => {
            setHistoryIndex(-1)
            setCommand(e.target.value)
          }}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={isRunning ? 'Running...' : 'Type a command — Ctrl+↑ recalls history'}
          disabled={isRunning}
          spellCheck={false}
          autoComplete="off"
        />
      </div>
    </>
  )
}
