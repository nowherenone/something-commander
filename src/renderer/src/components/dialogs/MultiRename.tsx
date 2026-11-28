import React, { useState, useMemo, useCallback, useEffect, useId, useRef } from 'react'
import type { Entry } from '@shared/types'
import { showToast } from '../layout/Toast'
import { Modal } from '../primitives/Modal'
import { friendlyFileError } from '../../utils/error-messages'
import { stripErrorPrefixes } from '../../utils/friendly-error'
import { invalidEntryNameReason } from '../../utils/entry-helpers'
import styles from '../../styles/dialogs.module.css'

interface MultiRenameProps {
  entries: Entry[]
  pluginId: string
  /**
   * Every name in the folder being renamed in (not just the selected ones),
   * so a new name that would land on a bystander is caught in the preview.
   */
  siblingNames?: readonly string[]
  onClose: () => void
  onDone: () => void
}

export interface RenameRules {
  searchPattern: string
  replacePattern: string
  useRegex: boolean
  counter: number
  counterPad: number
  caseMode: 'none' | 'upper' | 'lower' | 'title'
}

export interface RenamePreview {
  entry: Entry
  oldName: string
  newName: string
  changed: boolean
  /** Why this rename cannot be carried out; null when it is fine. */
  problem: string | null
}

/**
 * New names for `entries` under `rules`, with every row checked for the
 * things a bare rename would silently get wrong:
 *  - an empty name, "." / "..", or a path separator (a rename is not a move);
 *  - two rows ending up with the same name (they would overwrite each other);
 *  - a name already taken by another file in the folder.
 * A single problem blocks the whole batch — nothing is renamed half-way into
 * a collision.
 */
export function computeRenamePreviews(
  entries: readonly Entry[],
  rules: RenameRules,
  siblingNames: readonly string[] = []
): RenamePreview[] {
  let regex: RegExp | null = null
  if (rules.searchPattern && rules.useRegex) {
    try {
      regex = new RegExp(rules.searchPattern, 'g')
    } catch {
      regex = null // invalid regex: nothing changes
    }
  }
  // The counter advances once per file that actually uses it.
  let nextCounter = rules.counter
  const rows = entries.map((entry) => {
    let newName = entry.name
    if (rules.searchPattern) {
      if (rules.useRegex) {
        if (regex) newName = newName.replace(regex, rules.replacePattern)
      } else {
        newName = newName.split(rules.searchPattern).join(rules.replacePattern)
      }
    }
    if (newName.includes('[C]')) {
      const num = nextCounter.toString().padStart(rules.counterPad, '0')
      nextCounter++
      newName = newName.replace(/\[C\]/g, num)
    }
    switch (rules.caseMode) {
      case 'upper':
        newName = newName.toUpperCase()
        break
      case 'lower':
        newName = newName.toLowerCase()
        break
      case 'title':
        newName = newName.replace(
          /\w\S*/g,
          (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase()
        )
        break
    }
    return { entry, oldName: entry.name, newName, changed: newName !== entry.name }
  })

  // Final name of every row (unchanged rows keep theirs) → how many rows want it.
  const finalCount = new Map<string, number>()
  for (const r of rows) finalCount.set(r.newName, (finalCount.get(r.newName) || 0) + 1)
  const taken = new Set(siblingNames)
  for (const r of rows) taken.add(r.oldName)

  return rows.map((r): RenamePreview => {
    if (!r.changed) return { ...r, problem: null }
    let problem = invalidEntryNameReason(r.newName)
    if (!problem && r.newName !== r.newName.trim()) problem = 'The name starts or ends with a space'
    if (!problem && (finalCount.get(r.newName) || 0) > 1) {
      problem = 'Same new name as another file in this list'
    }
    if (!problem && taken.has(r.newName)) {
      // A case-only change of the file itself (a.txt → A.TXT) is not a clash.
      problem = `A file named "${r.newName}" already exists`
    }
    return { ...r, problem }
  })
}

/** One finished multi-rename batch, kept so it can be undone (Ctrl+M → Undo). */
export interface RenameBatch {
  pluginId: string
  /** Each file as it is NOW (after the rename) and the name it had before. */
  items: Array<{ entry: Entry; previousName: string }>
}

let lastBatch: RenameBatch | null = null

/** The batch "Undo last rename" would revert; null when there is none. */
export function getLastRenameBatch(): RenameBatch | null {
  return lastBatch
}

/** Test hook. */
export function setLastRenameBatch(batch: RenameBatch | null): void {
  lastBatch = batch
}

/** `entry` as it is after being renamed to `newName`: same folder, new id and name. */
export function renamedEntry(entry: Entry, newName: string): Entry | null {
  const trailing = /[\\/]$/.test(entry.id) ? entry.id.slice(-1) : ''
  const bare = trailing ? entry.id.slice(0, -1) : entry.id
  if (!bare.endsWith(entry.name)) return null
  return { ...entry, id: bare.slice(0, bare.length - entry.name.length) + newName + trailing, name: newName }
}

/**
 * Whether the last batch can be undone from a dialog listing `folderNames`:
 * same plugin, and every renamed file is still there under its new name while
 * none of the old names has been taken since.
 */
export function canUndoBatch(
  batch: RenameBatch | null,
  pluginId: string,
  folderNames: readonly string[]
): batch is RenameBatch {
  if (!batch || batch.pluginId !== pluginId || batch.items.length === 0) return false
  const names = new Set(folderNames)
  const renamedNow = new Set(batch.items.map((i) => i.entry.name))
  return batch.items.every(
    (i) => names.has(i.entry.name) && (!names.has(i.previousName) || renamedNow.has(i.previousName))
  )
}

/** Enter means "apply" only in a field you type in. */
function isTextField(el: Element | null): boolean {
  if (!(el instanceof HTMLInputElement)) return false
  return ['text', 'number', 'search', ''].includes(el.type)
}

export function MultiRename({
  entries,
  pluginId,
  siblingNames,
  onClose,
  onDone
}: MultiRenameProps): React.JSX.Element {
  const [searchPattern, setSearchPattern] = useState('')
  const [replacePattern, setReplacePattern] = useState('')
  const [useRegex, setUseRegex] = useState(false)
  const [counter, setCounter] = useState(1)
  const [counterPad, setCounterPad] = useState(1)
  const [caseMode, setCaseMode] = useState<'none' | 'upper' | 'lower' | 'title'>('none')
  const [isApplying, setIsApplying] = useState(false)
  const ids = useId()
  // Per-file failures from the last apply — the dialog stays open so each
  // failed rename is reviewable instead of being aggregated into one toast (F-07).
  const [failures, setFailures] = useState<Array<{ name: string; message: string }>>([])

  const previews = useMemo(
    () =>
      computeRenamePreviews(
        entries,
        { searchPattern, replacePattern, useRegex, counter, counterPad, caseMode },
        siblingNames
      ),
    [entries, siblingNames, searchPattern, replacePattern, useRegex, counter, counterPad, caseMode]
  )

  const changedCount = previews.filter((p) => p.changed).length
  const problemCount = previews.filter((p) => p.problem).length
  const canApply = changedCount > 0 && problemCount === 0 && !isApplying
  const filesWord = (n: number): string => `${n} file${n === 1 ? '' : 's'}`

  const handleApply = useCallback(async () => {
    const toRename = previews.filter((p) => p.changed)
    // Never start a batch that contains a collision or an invalid name.
    if (toRename.length === 0 || previews.some((p) => p.problem)) return
    setIsApplying(true)
    setFailures([])
    const failed: Array<{ name: string; message: string }> = []

    for (const { entry, newName } of toRename) {
      try {
        const result = await window.api.plugins.executeOperation(pluginId, {
          op: 'rename',
          entry,
          newName
        })
        if (!result.success) {
          failed.push({
            name: `${entry.name} → ${newName}`,
            message: result.errors?.[0]?.message || 'Rename failed'
          })
        }
      } catch (err) {
        failed.push({
          name: `${entry.name} → ${newName}`,
          message: stripErrorPrefixes(err instanceof Error ? err.message : String(err))
        })
      }
    }

    setIsApplying(false)

    if (failed.length > 0) {
      // Keep the dialog open with the per-file list; headline uses the
      // friendly wording, the raw OS text stays in each row's detail (F-07).
      setFailures(failed)
      return
    }

    // Remember the batch so Ctrl+M → "Undo last rename" can put it back.
    const items = toRename
      .map(({ entry, newName }) => {
        const now = renamedEntry(entry, newName)
        return now ? { entry: now, previousName: entry.name } : null
      })
      .filter((i): i is { entry: Entry; previousName: string } => i !== null)
    lastBatch = items.length === toRename.length ? { pluginId, items } : null

    onDone()
    if (toRename.length > 0) {
      showToast(
        `Renamed ${toRename.length} item${toRename.length === 1 ? '' : 's'}` +
          (lastBatch ? ' — Ctrl+M offers Undo' : ''),
        { variant: 'success', duration: 5000 }
      )
    }
  }, [previews, pluginId, onDone])

  // Undo the last batch: every file back to its previous name.
  const folderNames = useMemo(
    () => [...(siblingNames ?? []), ...entries.map((e) => e.name)],
    [siblingNames, entries]
  )
  const undoBatch = getLastRenameBatch()
  const canUndo = !isApplying && canUndoBatch(undoBatch, pluginId, folderNames)
  const handleUndo = useCallback(async () => {
    const batch = getLastRenameBatch()
    if (!canUndoBatch(batch, pluginId, folderNames)) return
    setIsApplying(true)
    setFailures([])
    const failed: Array<{ name: string; message: string }> = []
    for (const { entry, previousName } of batch.items) {
      try {
        const result = await window.api.plugins.executeOperation(pluginId, {
          op: 'rename',
          entry,
          newName: previousName
        })
        if (!result.success) {
          failed.push({ name: `${entry.name} → ${previousName}`, message: result.errors?.[0]?.message || 'Rename failed' })
        }
      } catch (err) {
        failed.push({
          name: `${entry.name} → ${previousName}`,
          message: stripErrorPrefixes(err instanceof Error ? err.message : String(err))
        })
      }
    }
    setIsApplying(false)
    lastBatch = null
    if (failed.length > 0) {
      setFailures(failed)
      return
    }
    onDone()
    showToast(`Restored ${batch.items.length} name${batch.items.length === 1 ? '' : 's'}`, {
      variant: 'success',
      duration: 3000
    })
  }, [pluginId, folderNames, onDone])

  // Keyboard, wherever the focus is inside the dialog: Esc always closes.
  // Enter applies only from a text / number field (and the Rename button,
  // which clicks itself) — never from the Regex checkbox or the case list,
  // where a stray Enter used to start a batch nobody had looked at.
  const applyRef = useRef(handleApply)
  applyRef.current = handleApply
  const canApplyRef = useRef(canApply)
  canApplyRef.current = canApply
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key !== 'Enter' || e.ctrlKey || e.altKey || e.metaKey) return
      const el = document.activeElement
      if (!isTextField(el)) return
      e.preventDefault()
      e.stopPropagation()
      if (canApplyRef.current) void applyRef.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <Modal
      id="multi-rename"
      onClose={onClose}
      title="Multi-Rename Tool (Ctrl+M)"
      dialogStyle={{ width: '75vw', height: '75vh' }}
      bodyStyle={{ padding: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      footer={
        <>
          <span
            className={styles.mutedText}
            style={{ flex: 1, color: problemCount > 0 ? 'var(--danger)' : undefined }}
            data-testid="rename-summary"
          >
            {failures.length > 0
              ? `${failures.length} rename${failures.length === 1 ? '' : 's'} failed — fix or skip, then apply again`
              : problemCount > 0
                ? `${problemCount} name conflict${problemCount === 1 ? '' : 's'} — nothing will be renamed until ${problemCount === 1 ? 'it is' : 'they are'} resolved`
                : `${changedCount} of ${filesWord(entries.length)} will be renamed`}
          </span>
          {canUndo && (
            <button
              className={`${styles.btn} ${styles.btnSecondary}`}
              onClick={() => void handleUndo()}
              data-testid="rename-undo"
              title={undoBatch.items.map((i) => `${i.entry.name} → ${i.previousName}`).join('\n')}
            >
              Undo last rename ({filesWord(undoBatch.items.length)})
            </button>
          )}
          <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={onClose}>
            {failures.length > 0 ? 'Close' : 'Cancel'}
          </button>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={handleApply}
            disabled={!canApply}
            data-testid="rename-apply"
          >
            {isApplying ? 'Renaming...' : `Rename ${filesWord(changedCount)}`}
          </button>
        </>
      }
    >
        <div className={styles.formToolbar}>
          <div className={styles.formRow}>
            <label className={styles.formLabel} htmlFor={`${ids}-search`}>Search:</label>
            <input
              id={`${ids}-search`}
              autoFocus
              value={searchPattern}
              onChange={(e) => setSearchPattern(e.target.value)}
              spellCheck={false}
              placeholder="Text to find"
              className={styles.formInput}
            />
          </div>
          {/* Tab goes Search → Replace: the checkbox comes after the text fields. */}
          <div className={styles.formRow}>
            <label className={styles.formLabel} htmlFor={`${ids}-replace`}>Replace:</label>
            <input
              id={`${ids}-replace`}
              value={replacePattern}
              onChange={(e) => setReplacePattern(e.target.value)}
              spellCheck={false}
              placeholder="Replacement ([C] = counter)"
              className={styles.formInput}
            />
            <label className={styles.formCheck}>
              <input
                type="checkbox"
                checked={useRegex}
                onChange={(e) => setUseRegex(e.target.checked)}
              />
              Regex
            </label>
          </div>
          <div className={styles.formRow}>
            <label className={styles.formLabel} htmlFor={`${ids}-case`}>Case:</label>
            <select
              id={`${ids}-case`}
              value={caseMode}
              onChange={(e) => setCaseMode(e.target.value as typeof caseMode)}
              className={styles.settingsSelect}
              style={{ width: 120 }}
            >
              <option value="none">No change</option>
              <option value="upper">UPPER</option>
              <option value="lower">lower</option>
              <option value="title">Title Case</option>
            </select>
            <label
              className={styles.formLabel}
              style={{ width: 'auto', marginLeft: 'var(--space-4)' }}
              htmlFor={`${ids}-counter`}
            >
              Counter start:
            </label>
            <input
              id={`${ids}-counter`}
              type="number"
              value={counter}
              onChange={(e) => setCounter(Number(e.target.value))}
              className={styles.settingsInput}
              style={{ width: 64 }}
              min={0}
            />
            <label className={styles.formLabel} style={{ width: 'auto' }} htmlFor={`${ids}-digits`}>
              Digits:
            </label>
            <input
              id={`${ids}-digits`}
              type="number"
              value={counterPad}
              onChange={(e) => setCounterPad(Number(e.target.value))}
              className={styles.settingsInput}
              style={{ width: 56 }}
              min={1}
              max={10}
            />
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <table className={styles.dataTable}>
            <thead>
              <tr>
                <th style={{ width: '45%' }}>Old Name</th>
                <th style={{ width: 28 }} />
                <th style={{ width: '45%' }}>New Name</th>
              </tr>
            </thead>
            <tbody>
              {previews.map((p, i) => (
                <tr
                  key={i}
                  className={p.changed ? styles.rowChanged : undefined}
                  data-conflict={p.problem ? 'true' : undefined}
                  title={p.problem || undefined}
                >
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                    {p.oldName}
                  </td>
                  <td style={{ color: p.problem ? 'var(--danger)' : 'var(--text-muted)', textAlign: 'center' }}>
                    {p.problem ? '\u26A0' : p.changed ? '\u2192' : ''}
                  </td>
                  <td
                    style={{
                      fontFamily: 'var(--font-mono)',
                      color: p.problem
                        ? 'var(--danger)'
                        : p.changed
                          ? 'var(--accent)'
                          : 'var(--text-muted)',
                      fontWeight: p.changed ? 600 : 400
                    }}
                  >
                    {p.newName}
                    {p.problem && (
                      <span
                        data-testid="rename-conflict"
                        style={{
                          marginLeft: 'var(--space-4)',
                          fontFamily: 'var(--font-ui)',
                          fontWeight: 400,
                          fontSize: 'var(--font-size-small)'
                        }}
                      >
                        — {p.problem}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {failures.length > 0 && (
          <div className={styles.renameFailures} role="alert" data-testid="rename-failures">
            <div className={styles.renameFailuresTitle}>
              Renamed {previews.filter((p) => p.changed).length - failures.length} of{' '}
              {previews.filter((p) => p.changed).length} — {failures.length} failed
            </div>
            <ul className={styles.renameFailuresList}>
              {failures.map((f, i) => (
                <li key={i}>
                  <span className={styles.renameFailureName}>{f.name}</span>
                  <span className={styles.renameFailureMsg}>
                    {friendlyFileError(stripErrorPrefixes(f.message))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

    </Modal>
  )
}
