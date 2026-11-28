import React, { useCallback, useRef, useEffect, useLayoutEffect } from 'react'
import { useAppStore } from '../../stores/app-store'
import { usePanelStore } from '../../stores/panel-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useOverlayStore } from '../../stores/overlay-store'
import { useCommandLineStore, insertIntoCommandLine } from '../../stores/command-line-store'
import {
  describeCommandResult,
  parseCd,
  parseShellCd,
  resolveCdTarget,
  shellCdProbe
} from '../../utils/command-line'
import { archiveExitTarget, parseArchivePath } from '../../utils/archive-path'
import { friendlyError } from '../../utils/friendly-error'
import { isModalOpen } from '../../hooks/useKeyboard'
import { showToast } from './Toast'
import '../../services/entry-saved-refresh'
import styles from '../../styles/commandline.module.css'

const OUTPUT_OVERLAY_ID = 'command-output'
const LOCAL = 'local-filesystem'

/** The newest focus request already honoured — a remount must not replay it. */
let handledFocusRequest = 0
let runCounter = 0

function isWindowsHost(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.platform?.startsWith('Win')
}

function isAbsoluteOrHome(arg: string): boolean {
  return arg === '' || arg === '~' || /^~[\\/]/.test(arg) || /^([a-zA-Z]:[\\/]|[\\/])/.test(arg)
}

/** Open `target` (a local folder) in the panel, or say plainly why not. */
async function goLocalFolder(panelId: 'left' | 'right', target: string, typed: string): Promise<void> {
  const exists = await window.api.plugins.exists(LOCAL, target).catch(() => false)
  if (!exists) {
    showToast(`No such folder: ${typed}`, { variant: 'error' })
    return
  }
  const st = await window.api.plugins.statEntry(LOCAL, target).catch(() => null)
  if (st && st.isDirectory === false) {
    showToast(`Not a folder: ${typed}`, { variant: 'error' })
    return
  }
  const store = usePanelStore.getState()
  if (store.getActiveTab(panelId).pluginId === LOCAL) await store.navigate(panelId, target)
  else await store.navigateWithPlugin(panelId, LOCAL, target)
}

/**
 * `cd` from wherever the panel is. A local folder resolves the argument the
 * usual way; inside an archive relative paths walk the archive (and `..` at
 * its root leaves it); from the Filesystems page or a network panel a full
 * path or `~` jumps to that local folder.
 */
export async function changeDirectory(panelId: 'left' | 'right', arg: string): Promise<void> {
  const store = usePanelStore.getState()
  const tab = store.getActiveTab(panelId)
  if (arg === '-') {
    await store.goBack(panelId)
    return
  }
  const home = await window.api.util.getHomeDir().catch(() => '')

  if (tab.pluginId === LOCAL && tab.locationId) {
    await goLocalFolder(panelId, resolveCdTarget(tab.locationId, arg, home), arg)
    return
  }
  if (isAbsoluteOrHome(arg)) {
    await goLocalFolder(panelId, resolveCdTarget(home, arg, home), arg)
    return
  }
  if (tab.pluginId === 'archive' && tab.locationId) {
    const { archive, internal } = parseArchivePath(tab.locationId)
    const inside = internal.split('/').filter(Boolean)
    const steps = arg.split(/[\\/]+/).filter((p) => p !== '' && p !== '.')
    for (let i = 0; i < steps.length; i++) {
      if (steps[i] !== '..') {
        inside.push(steps[i])
        continue
      }
      if (inside.length > 0) {
        inside.pop()
        continue
      }
      // `..` at the archive root: out to the folder that holds the archive.
      const exit = archiveExitTarget(tab.locationId)
      if (!exit) return
      const rest = steps.slice(i + 1).join('/')
      if (exit.pluginId === LOCAL && exit.locationId) {
        await goLocalFolder(panelId, resolveCdTarget(exit.locationId, rest || '.', home), arg)
      } else {
        await store.navigateWithPlugin(panelId, exit.pluginId, exit.locationId)
      }
      return
    }
    const target = `${archive}::${inside.length ? inside.join('/') + '/' : ''}`
    if (inside.length > 0) {
      const st = await window.api.plugins.statEntry('archive', target).catch(() => null)
      if (!st || st.isDirectory === false) {
        showToast(`${st ? 'Not a folder' : 'No such folder'}: ${arg}`, { variant: 'error' })
        return
      }
    }
    await store.navigate(panelId, target)
    return
  }
  showToast(
    tab.pluginId === LOCAL
      ? 'Type a full path (cd /some/folder) — this page is not a folder'
      : 'cd needs a full local path here (cd /some/folder)'
  )
}

/**
 * Total Commander-style command line. It does not need to be clicked: typing
 * in a file panel lands here (see useKeyboard), Ctrl+Enter / Ctrl+Shift+Enter
 * add the cursor file's name / path and Ctrl+P the panel's directory. The
 * arrows always drive the file list; Tab, the function keys and paging do too.
 * An EMPTY line never keeps a key from the panels: Enter opens the cursor
 * item, Backspace goes up — exactly as if the line were not there.
 */
export function CommandLine(): React.JSX.Element {
  const command = useCommandLineStore((s) => s.text)
  const setCommand = useCommandLineStore((s) => s.setText)
  const focusRequest = useCommandLineStore((s) => s.focusRequest)
  const output = useCommandLineStore((s) => s.output)
  const setOutput = useCommandLineStore((s) => s.setOutput)
  const running = useCommandLineStore((s) => s.running)
  const recall = useCommandLineStore((s) => s.recall)
  const inputRef = useRef<HTMLInputElement>(null)
  const outputRef = useRef<HTMLPreElement>(null)

  const activePanel = useAppStore((s) => s.activePanel)
  const panelSlice = usePanelStore((s) => s[activePanel])
  const refresh = usePanelStore((s) => s.refresh)
  const activeTabId = panelSlice.activeTabId
  const tab = panelSlice.tabs.find((t) => t.id === activeTabId) || panelSlice.tabs[0]
  const cwd = tab?.locationDisplay || ''

  // Focus only on an explicit summon (typing / inserting / history from a
  // panel) — never just because the bar was mounted (Settings ▸ "Show command
  // line" must not pull focus out of the Settings dialog), never under a modal.
  useEffect(() => {
    if (focusRequest < handledFocusRequest) handledFocusRequest = 0 // store was reset
    if (focusRequest === handledFocusRequest) return
    handledFocusRequest = focusRequest
    if (isModalOpen()) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [focusRequest])

  /** Give the keyboard back to the file panels. */
  const leave = useCallback(() => inputRef.current?.blur(), [])

  const closeOutput = useCallback(() => {
    setOutput(null)
    const s = useCommandLineStore.getState()
    if (s.text === '' && !s.running && document.activeElement !== inputRef.current) s.dismiss()
    if (outputRef.current && outputRef.current === document.activeElement) outputRef.current.blur()
  }, [setOutput])

  const cancelRunning = useCallback(() => {
    const r = useCommandLineStore.getState().running
    if (r) void window.api.util.cancelCommand(r.id)
  }, [])

  // Esc from the file panels, one thing per press: stop the running command,
  // then clear a half-typed line, then close the output.
  const hasText = command !== ''
  useEffect(() => {
    if (!output && !running && !hasText) return
    const onEscape = (): void => {
      const s = useCommandLineStore.getState()
      if (s.running) cancelRunning()
      else if (s.text !== '') s.dismiss()
      else closeOutput()
      // The overlay stack pops whatever it just called; put the entry back
      // while there is still something for the next Esc to do.
      queueMicrotask(() => {
        const now = useCommandLineStore.getState()
        if (now.output || now.running || now.text !== '') {
          useOverlayStore.getState().push({ id: OUTPUT_OVERLAY_ID, onEscape })
        }
      })
    }
    useOverlayStore.getState().push({ id: OUTPUT_OVERLAY_ID, onEscape })
    return () => {
      useOverlayStore.setState((s) => ({
        overlays: s.overlays.filter((o) => o.id !== OUTPUT_OVERLAY_ID)
      }))
    }
  }, [output, running, hasText, closeOutput, cancelRunning])

  // New output opens at its END — that is where a command's result is.
  useLayoutEffect(() => {
    const el = outputRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [output])

  const scrollOutput = useCallback((key: string): boolean => {
    const el = outputRef.current
    if (!el) return false
    const page = Math.max(40, el.clientHeight * 0.85)
    switch (key) {
      case 'PageUp': el.scrollTop -= page; return true
      case 'PageDown': el.scrollTop += page; return true
      case 'Home': el.scrollTop = 0; return true
      case 'End': el.scrollTop = el.scrollHeight; return true
      case 'ArrowUp': el.scrollTop -= 20; return true
      case 'ArrowDown': el.scrollTop += 20; return true
      default: return false
    }
  }, [])

  // Shift+PgUp / Shift+PgDn (terminal habit) scroll the output from anywhere —
  // the panels or the command line — without having to click into it.
  useEffect(() => {
    if (!output) return
    const onKey = (e: KeyboardEvent): void => {
      if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key !== 'PageUp' && e.key !== 'PageDown') return
      if (isModalOpen()) return
      const el = document.activeElement
      const otherInput =
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
        el !== inputRef.current
      if (otherInput) return
      if (scrollOutput(e.key)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [output, scrollOutput])

  const runCommand = useCallback(
    async (cmd: string) => {
      const line = cmd.trim()
      if (!line) return
      const store = useCommandLineStore.getState()
      if (store.running) {
        showToast('A command is still running — Esc or Ctrl+C stops it')
        return
      }
      const panelTab = usePanelStore.getState().getActiveTab(activePanel)
      const localDir = panelTab.pluginId === LOCAL ? panelTab.locationId : null

      // `cd` moves the panel — a child shell's directory change would be lost.
      // It is handled before anything else, so it also works from inside an
      // archive and from the Filesystems page.
      const cdArg = parseCd(line)
      if (cdArg !== null) {
        store.remember(line)
        store.dismiss()
        leave()
        await changeDirectory(activePanel, cdArg)
        return
      }
      const shellOverride = useSettingsStore.getState().shell.trim() || undefined
      const shellCd = parseShellCd(line)
      if (shellCd !== null) {
        // `cd $HOME`, `cd ~user`: only the shell knows where that is — ask it.
        store.remember(line)
        store.dismiss()
        leave()
        const home = await window.api.util.getHomeDir().catch(() => '')
        const probe = await window.api.util
          .runCommand(shellCdProbe(shellCd, isWindowsHost()), localDir || home, shellOverride)
          .catch(() => null)
        const dir = probe && probe.code === 0 ? probe.stdout.trim().split(/\r?\n/).pop() || '' : ''
        if (!dir) {
          showToast(`No such folder: ${shellCd}`, { variant: 'error' })
          return
        }
        await goLocalFolder(activePanel, dir, shellCd)
        return
      }

      // A shell needs a real directory: not the drives list, not an archive.
      if (!localDir) {
        showToast('Commands run in local folders — cd to one first (cd works from here)')
        return
      }
      store.remember(line)

      // The line empties and stays usable while the command runs: what is
      // typed now is the next command.
      const id = `cmd-${Date.now()}-${++runCounter}`
      store.setRunning({ id, command: line })
      store.setText('')
      let shown = false
      try {
        const result = await window.api.util.runCommand(line, localDir, shellOverride, id)
        const outcome = describeCommandResult(result)
        if (outcome.text) {
          setOutput({ text: outcome.text, isError: outcome.isError })
          shown = true
        } else if (outcome.notice) {
          showToast(outcome.notice, outcome.isError ? { variant: 'error' } : undefined)
        }
      } catch (err) {
        setOutput({ text: friendlyError(err), isError: true })
        shown = true
      }
      useCommandLineStore.getState().setRunning(null)

      // Nothing typed meanwhile: the panels get the keyboard back; the bar
      // stays up while there is output to read.
      const after = useCommandLineStore.getState()
      if (after.text === '') {
        if (!shown) after.dismiss()
        leave()
      }
      void refresh('left').catch(() => {})
      void refresh('right').catch(() => {})
    },
    [refresh, leave, activePanel, setOutput]
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const mod = e.ctrlKey || e.metaKey
      const empty = command === ''
      if (e.key === 'Enter') {
        if (mod) {
          e.preventDefault()
          e.stopPropagation()
          insertIntoCommandLine(e.shiftKey ? 'path' : 'name')
        } else if (empty) {
          // Nothing to run: Enter belongs to the panel (opens the cursor item).
          leave()
        } else {
          e.preventDefault()
          e.stopPropagation()
          void runCommand(command)
        }
      } else if (
        empty &&
        !mod &&
        !e.altKey &&
        (e.key === 'Backspace' || e.key === 'Home' || e.key === 'End' || e.key === ' ')
      ) {
        // An empty line has nothing to edit: these are panel keys.
        leave()
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c' && running) {
        // Ctrl+C stops the running command — unless text is selected to copy.
        const el = e.currentTarget
        if (el.selectionStart === el.selectionEnd) {
          e.preventDefault()
          e.stopPropagation()
          cancelRunning()
        }
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        insertIntoCommandLine('dir')
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        e.stopPropagation()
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
        // One thing per press: stop the command, else clear the line, else
        // close the output.
        if (running) {
          cancelRunning()
          return
        }
        if (empty && output) setOutput(null)
        useCommandLineStore.getState().dismiss()
        leave()
      }
    },
    [command, output, running, runCommand, recall, leave, activePanel, setOutput, cancelRunning]
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value
      setCommand(value)
      // Emptied by Backspace/Delete: hand the keyboard back, so the next
      // Enter / Backspace reaches the panel instead of an empty text field.
      if (value === '') leave()
    },
    [setCommand, leave]
  )

  const handleBlur = useCallback(() => {
    const s = useCommandLineStore.getState()
    if (s.text === '' && !s.output && !s.running) s.dismiss()
  }, [])

  const handleOutputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLPreElement>) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeOutput()
      } else if (scrollOutput(e.key)) {
        // The drawer has focus: paging keys scroll it instead of the panel.
        e.preventDefault()
        e.stopPropagation()
      }
    },
    [closeOutput, scrollOutput]
  )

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
              <span className={styles.outputHint}>Shift+PgUp / PgDn scroll · Esc to close</span>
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
            <pre
              ref={outputRef}
              tabIndex={0}
              aria-label="Command output text"
              onKeyDown={handleOutputKeyDown}
              className={`${styles.output} ${output.isError ? styles.outputError : ''}`}
            >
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
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={
            running ? 'Type the next command…' : 'Type a command — Ctrl+↑ recalls history'
          }
          spellCheck={false}
          autoComplete="off"
        />
        {running && (
          <span className={styles.running} role="status" title={running.command}>
            <span className={styles.runningText}>Running: {running.command}</span>
            <button
              type="button"
              className={styles.cancelRun}
              onClick={cancelRunning}
              title="Stop the command (Esc or Ctrl+C)"
            >
              Stop (Esc)
            </button>
          </span>
        )}
      </div>
    </>
  )
}
