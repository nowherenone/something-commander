import React from 'react'
import { Modal } from '../primitives/Modal'
import styles from '../../styles/dialogs.module.css'
import { useKeybindingsStore, type Keybinding } from '../../stores/keybindings-store'
import { chordFor } from '../../commands/catalog'

declare const __APP_VERSION__: string

/**
 * About + Help. Doubles as the F1 "Help" surface from the function-key bar:
 * the shortcut table answers "what can I do here" for newcomers (the app's
 * only in-product help), so it lives here rather than in a separate dialog.
 */
/**
 * Help rows: commands (their CURRENT chords, so a rebinding shows here too)
 * and the fixed list keys. A command left without a key is left out.
 */
const HELP_ROWS: ReadonlyArray<{ actions: readonly string[]; fixed?: string; desc: string }> = [
  { actions: ['copy', 'move'], desc: 'Copy / Move to other panel' },
  { actions: ['mkdir', 'delete'], desc: 'New folder / Delete' },
  { actions: ['rename'], desc: 'Rename' },
  { actions: ['view', 'edit'], desc: 'View / Edit file' },
  { actions: [], fixed: 'Tab', desc: 'Switch panel' },
  { actions: [], fixed: 'Space / Insert', desc: 'Select files' },
  { actions: ['copyNames'], desc: 'Copy selected names' },
  { actions: ['pack', 'unpack'], desc: 'Pack to ZIP / Unpack' },
  { actions: ['search'], desc: 'Search' },
  { actions: ['commandPalette'], desc: 'Command palette (every command)' },
  { actions: [], fixed: 'Alt+F / M / V / T', desc: 'Open a menu' }
]

/** The help table for the given bindings: [keys, description] rows. */
export function helpShortcuts(bindings: ReadonlyArray<Keybinding>): Array<readonly [string, string]> {
  const rows: Array<readonly [string, string]> = []
  for (const row of HELP_ROWS) {
    if (row.fixed) {
      rows.push([row.fixed, row.desc])
      continue
    }
    const keys = row.actions.map((a) => chordFor(a, bindings))
    if (keys.every((k) => !k)) continue
    rows.push([keys.map((k) => k || '—').join(' / '), row.desc])
  }
  return rows
}

interface AboutDialogProps {
  onClose: () => void
}

export function AboutDialog({ onClose }: AboutDialogProps): React.JSX.Element {
  const bindings = useKeybindingsStore((s) => s.bindings)
  const shortcuts = helpShortcuts(bindings)
  return (
    <Modal
      id="about"
      onClose={onClose}
      title="About"
      width={420}
      footer={
        <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={onClose} data-testid="about-close">
          Close
        </button>
      }
    >
      <div data-testid="about-dialog">
        <div className={styles.aboutHeader}>
          <div className={styles.aboutName}>Something Commander</div>
          <div className={styles.aboutVersion} data-testid="about-version">Version {__APP_VERSION__}</div>
          <p className={styles.aboutTagline}>
            A modern orthodox two-panel file manager.
          </p>
        </div>

        <div className={styles.settingsGroup}>
          <div className={styles.settingsGroupTitle}>Shortcuts</div>
          <table className={styles.dataTable}>
            <tbody>
              {shortcuts.map(([key, desc]) => (
                <tr key={desc}>
                  <td className={styles.aboutKey}>{key}</td>
                  <td className={styles.mutedText}>{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.settingsHint}>
            The full list lives in Settings ▸ Keyboard. Every action is also in the menus.
          </p>
        </div>

        <p className={styles.aboutLinks}>
          <a
            href="https://github.com/nowherenone/something-commander/releases"
            target="_blank"
            rel="noreferrer noopener"
          >
            Releases
          </a>
          <span aria-hidden="true"> · </span>
          <a
            href="https://github.com/nowherenone/something-commander"
            target="_blank"
            rel="noreferrer noopener"
          >
            Project page
          </a>
        </p>
        <p className={styles.aboutLicense}>MIT License · Something Commander Contributors</p>
      </div>
    </Modal>
  )
}
