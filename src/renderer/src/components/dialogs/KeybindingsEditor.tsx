import React, { useEffect, useMemo, useState } from 'react'
import { useKeybindingsStore, chordKey, type Keybinding } from '../../stores/keybindings-store'
import { chordProblem, commandLabel, desktopTakesChord, formatChord, isRemappable } from '../../commands/catalog'
import dialogStyles from '../../styles/dialogs.module.css'
import styles from '../../styles/palette.module.css'

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'])

/** Shortcuts that live outside the binding table (always on). */
const FIXED: ReadonlyArray<readonly [string, string]> = [
  ['Any letter', 'Start typing a command'],
  ['Ctrl+Enter', 'File name → command line (+Shift: full path)'],
  ['Ctrl+P', 'Current folder → command line'],
  ['Ctrl+Alt+letter', 'Quick filter starting with that letter'],
  ['Ctrl+PgUp / Ctrl+PgDn', 'Parent folder / open'],
  ['Num + / − / *', 'Select group / unselect group / invert']
]

const sameChord = (a: Keybinding, b: Keybinding): boolean =>
  a.key === b.key && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.shift === !!b.shift

/**
 * Settings ▸ Keyboard: click a shortcut, press the new keys. Esc cancels the
 * capture. Navigation primitives (arrows, Tab, Enter…) are shown but fixed.
 */
export function KeybindingsEditor(): React.JSX.Element {
  const bindings = useKeybindingsStore((s) => s.bindings)
  const updateBinding = useKeybindingsStore((s) => s.updateBinding)
  const resetBindings = useKeybindingsStore((s) => s.resetBindings)
  const [capturing, setCapturing] = useState<number | null>(null)
  const [filter, setFilter] = useState('')
  const [rejected, setRejected] = useState<string | null>(null)
  // Reset wipes every custom shortcut: it takes a second, explicit click.
  const [confirmReset, setConfirmReset] = useState(false)

  useEffect(() => {
    if (capturing === null) return
    const onKey = (e: KeyboardEvent): void => {
      // The capture owns the keyboard: nothing else may react to this press.
      e.preventDefault()
      e.stopImmediatePropagation()
      if (MODIFIER_KEYS.has(e.key)) return
      if (e.key === 'Escape') {
        setRejected(null)
        setCapturing(null)
        return
      }
      const all = useKeybindingsStore.getState().bindings
      const current = all[capturing]
      if (current) {
        const next: Keybinding = {
          action: current.action,
          key: chordKey(e),
          ...(e.ctrlKey ? { ctrl: true } : {}),
          ...(e.altKey ? { alt: true } : {}),
          ...(e.shiftKey ? { shift: true } : {})
        }
        const problem = chordProblem(next, capturing, all)
        if (problem) {
          // Refuse and keep listening: a binding that can't work is worse than none.
          setRejected(problem)
          return
        }
        updateBinding(capturing, next)
      }
      setRejected(null)
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing, updateBinding])

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return bindings
      .map((b, index) => ({ b, index, label: commandLabel(b.action), chord: formatChord(b) }))
      .filter((r) => !q || r.label.toLowerCase().includes(q) || r.chord.toLowerCase().includes(q))
      // What can be changed first; the fixed navigation keys go last.
      .sort((a, b) => Number(!isRemappable(a.b.action)) - Number(!isRemappable(b.b.action)))
  }, [bindings, filter])

  return (
    <div className={dialogStyles.settingsGroup}>
      <div className={dialogStyles.settingsGroupTitle}>Shortcuts</div>
      <p className={dialogStyles.settingsHint}>
        Click a shortcut and press the new keys. Esc cancels. Dashed ones are fixed.
      </p>
      <div className={styles.kbToolbar}>
        <input
          className={`${dialogStyles.settingsInput} ${styles.kbFilter}`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          spellCheck={false}
          placeholder="Filter by command or key"
          aria-label="Filter shortcuts"
        />
        <button
          className={`${dialogStyles.btn} ${dialogStyles.btnSecondary}`}
          data-testid="kb-reset-all"
          onBlur={() => setConfirmReset(false)}
          onClick={() => {
            if (!confirmReset) {
              setConfirmReset(true)
              return
            }
            resetBindings()
            setConfirmReset(false)
          }}
        >
          {confirmReset ? 'Click again to reset' : 'Reset all'}
        </button>
      </div>
      <div className={styles.kbScroll}>
        <table className={dialogStyles.dataTable}>
          <tbody>
            {rows.map(({ b, index, label, chord }) => {
              const clash = bindings.find((o, i) => i !== index && sameChord(o, b))
              return (
                <tr key={index}>
                  <td>{label}</td>
                  <td>
                    <button
                      className={`${styles.kbChord} ${capturing === index ? styles.kbCapturing : ''}`}
                      disabled={!isRemappable(b.action)}
                      aria-pressed={capturing === index}
                      onClick={() => {
                        setRejected(null)
                        setCapturing(index)
                      }}
                      aria-label={`Shortcut for ${label}: ${chord}. Click to change.`}
                    >
                      {capturing === index ? 'Press keys…' : chord}
                    </button>
                    {capturing === index && rejected && (
                      <span className={styles.kbConflict} role="alert">
                        {rejected}
                      </span>
                    )}
                    {desktopTakesChord(b) && (
                      <span className={styles.kbConflict} title="The desktop (window manager) takes this key before the app sees it">
                        taken by the desktop
                      </span>
                    )}
                    {clash && (
                      <span className={styles.kbConflict}>also {commandLabel(clash.action)}</span>
                    )}
                  </td>
                </tr>
              )
            })}
            {FIXED.map(([chord, label]) => (
              <tr key={chord}>
                <td>{label}</td>
                <td>
                  <button className={styles.kbChord} disabled>
                    {chord}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
