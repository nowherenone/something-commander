import React from 'react'
import { useAppStore, viewModeOf } from '../../stores/app-store'
import { useKeybindingsStore, type Keybinding } from '../../stores/keybindings-store'
import { commandLabel, isListOnlyCommand } from '../../commands/catalog'
import { dispatchCommand } from '../../commands/registry'
import styles from '../../styles/function-bar.module.css'

/** The command each key runs out of the box, and its short bar label. */
const DEFAULT_ACTIONS: Record<string, string> = {
  F1: 'about', F2: 'rename', F3: 'view', F4: 'edit', F5: 'copy',
  F6: 'move', F7: 'mkdir', F8: 'delete', F9: 'settings', F10: 'quit'
}
const SHORT_LABELS: Record<string, string> = {
  about: 'Help', rename: 'Rename', view: 'View', edit: 'Edit', copy: 'Copy',
  move: 'Move', mkdir: 'MkDir', delete: 'Delete', settings: 'Settings', quit: 'Quit'
}

/** The command currently bound to a bare function key, or null when none is. */
export function actionOnKey(fkey: string, bindings: ReadonlyArray<Keybinding>): string | null {
  return bindings.find((b) => b.key === fkey && !b.ctrl && !b.alt && !b.shift)?.action ?? null
}

/** What the bar prints under a key: the command that key runs NOW. */
export function fnKeyLabel(fkey: string, bindings: ReadonlyArray<Keybinding>): string {
  const action = actionOnKey(fkey, bindings)
  if (!action) return ''
  return SHORT_LABELS[action] ?? commandLabel(action).replace(/…$/, '')
}

interface FnKeyProps {
  fkey: string
  /** Handler for the key's default command. */
  onClick?: () => void
}

function FnKey({ fkey, onClick }: FnKeyProps): React.JSX.Element {
  const bindings = useKeybindingsStore((s) => s.bindings)
  const listVisible = useAppStore((s) => viewModeOf(s, s.activePanel) === 'brief')
  const action = actionOnKey(fkey, bindings)
  const label = fnKeyLabel(fkey, bindings)
  // Nothing bound, or a file-list command while no list is on screen.
  const disabled = !action || (!listVisible && isListOnlyCommand(action))
  const run = (): void => {
    if (disabled || !action) return
    // The button does what the key does: the default handler while the key
    // keeps its default command, the rebound command otherwise.
    if (action === DEFAULT_ACTIONS[fkey] && onClick) onClick()
    else dispatchCommand(action)
  }
  return (
    <button
      className={styles.fnButton}
      title={label ? `${fkey} ${label}` : `${fkey} (not assigned)`}
      aria-disabled={disabled || undefined}
      style={disabled ? { opacity: 0.45, cursor: 'default' } : undefined}
      onClick={run}
      // Mouse users don't expect a clicked key-bar button to keep focus and
      // re-fire on their next Enter/Space; keyboard activation keeps focus.
      onMouseUp={(e) => e.currentTarget.blur()}
    >
      <span className={styles.fnKey}>{fkey}</span>
      <span className={styles.fnLabel}>{label}</span>
    </button>
  )
}

interface FunctionKeyBarProps {
  onF1?: () => void
  onF2?: () => void
  onF3?: () => void
  onF4?: () => void
  onF5?: () => void
  onF6?: () => void
  onF7?: () => void
  onF8?: () => void
  onF9?: () => void
  onF10?: () => void
}

export function FunctionKeyBar({ onF1, onF2, onF3, onF4, onF5, onF6, onF7, onF8, onF9, onF10 }: FunctionKeyBarProps): React.JSX.Element {
  return (
    <div className={styles.bar}>
      <FnKey fkey="F1" onClick={onF1} />
      <FnKey fkey="F2" onClick={onF2} />
      <FnKey fkey="F3" onClick={onF3} />
      <FnKey fkey="F4" onClick={onF4} />
      <FnKey fkey="F5" onClick={onF5} />
      <FnKey fkey="F6" onClick={onF6} />
      <FnKey fkey="F7" onClick={onF7} />
      <FnKey fkey="F8" onClick={onF8} />
      <FnKey fkey="F9" onClick={onF9} />
      <FnKey fkey="F10" onClick={onF10} />
    </div>
  )
}
