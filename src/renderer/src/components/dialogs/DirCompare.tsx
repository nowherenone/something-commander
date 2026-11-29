import React, { useState, useCallback, useEffect, useMemo } from 'react'
import type { Entry } from '@shared/types'
import { formatCompactSize, formatDate } from '../../utils/format'
import { usePanelStore } from '../../stores/panel-store'
import { Modal } from '../primitives/Modal'
import dialogStyles from '../../styles/dialogs.module.css'
import styles from '../../styles/dircompare.module.css'
import { EntryIcon } from '../icons'

export type CompareStatus =
  | 'equal'
  | 'newer-left'
  | 'newer-right'
  | 'only-left'
  | 'only-right'
  /** Folders on both sides whose contents are not the same. */
  | 'differs'
  /** Folders on both sides, contents still being compared. */
  | 'checking'
  /** Folders on both sides that could not be read. */
  | 'unknown'

export interface CompareItem {
  name: string
  isContainer: boolean
  status: CompareStatus
  leftSize: number
  rightSize: number
  leftDate: number
  rightDate: number
}

/** What is known about a folder pair: undefined = not compared yet. */
export type FolderVerdicts = Record<string, 'equal' | 'differs' | 'unknown' | undefined>

interface DirCompareProps {
  leftPath: string
  rightPath: string
  leftEntries: Entry[]
  rightEntries: Entry[]
  onClose: () => void
  onSyncLeftToRight: (names: string[]) => void
  onSyncRightToLeft: (names: string[]) => void
}

/**
 * Compare two listings by name. Files: size, then date. Folders present on
 * both sides are NOT called equal on trust — their status comes from
 * `folders` (a recursive comparison), and reads "checking" until that is in.
 */
export function compareEntries(
  left: Entry[],
  right: Entry[],
  folders: FolderVerdicts = {}
): CompareItem[] {
  const leftMap = new Map(left.map((e) => [e.name, e]))
  const rightMap = new Map(right.map((e) => [e.name, e]))
  const allNames = new Set([...leftMap.keys(), ...rightMap.keys()])
  const items: CompareItem[] = []

  for (const name of allNames) {
    const l = leftMap.get(name)
    const r = rightMap.get(name)

    if (l && r) {
      let status: CompareStatus = 'equal'
      if (l.isContainer && r.isContainer) {
        status = folders[name] ?? 'checking'
      } else if (l.isContainer !== r.isContainer) {
        status = 'differs' // a file on one side, a folder on the other
      } else if (l.size !== r.size) {
        status = l.modifiedAt > r.modifiedAt ? 'newer-left' : 'newer-right'
      } else if (Math.abs(l.modifiedAt - r.modifiedAt) > 2000) {
        status = l.modifiedAt > r.modifiedAt ? 'newer-left' : 'newer-right'
      }
      items.push({
        name,
        isContainer: l.isContainer || r.isContainer,
        status,
        leftSize: l.size,
        rightSize: r.size,
        leftDate: l.modifiedAt,
        rightDate: r.modifiedAt
      })
    } else if (l) {
      items.push({
        name,
        isContainer: l.isContainer,
        status: 'only-left',
        leftSize: l.size,
        rightSize: -1,
        leftDate: l.modifiedAt,
        rightDate: 0
      })
    } else if (r) {
      items.push({
        name,
        isContainer: r.isContainer,
        status: 'only-right',
        leftSize: -1,
        rightSize: r.size,
        leftDate: 0,
        rightDate: r.modifiedAt
      })
    }
  }

  items.sort((a, b) => {
    if (a.isContainer && !b.isContainer) return -1
    if (!a.isContainer && b.isContainer) return 1
    return a.name.localeCompare(b.name)
  })

  return items
}

interface TreeItem {
  relativePath: string
  size: number
  isDirectory: boolean
}

/**
 * Do two folder trees hold the same things? Same relative paths (folders
 * included, so an extra empty folder counts) and the same size for every file.
 */
export function sameTree(left: readonly TreeItem[], right: readonly TreeItem[]): boolean {
  const index = (items: readonly TreeItem[]): Map<string, number> => {
    const map = new Map<string, number>()
    for (const item of items) {
      const key = item.relativePath.replace(/\\/g, '/').replace(/\/+$/, '')
      if (key) map.set(key, item.isDirectory ? -1 : item.size)
    }
    return map
  }
  const a = index(left)
  const b = index(right)
  if (a.size !== b.size) return false
  for (const [key, size] of a) {
    if (b.get(key) !== size) return false
  }
  return true
}

/** The parts of a panel tab that decide whether it can take part in a compare. */
export interface CompareSide {
  locationId: string | null
  error?: string | null
  entries: Entry[]
  /** The full listing while a quick filter narrows `entries`. */
  unfilteredEntries?: Entry[] | null
}

/**
 * Why two panels cannot be compared, or null when they can. Both sides must
 * be real folders: the Filesystems page lists drives and bookmarks, and a
 * sync from there would copy whole drives.
 */
export function compareBlocker(left: CompareSide, right: CompareSide): string | null {
  const isFolder = (s: CompareSide): boolean => s.locationId !== null && !s.error
  return isFolder(left) && isFolder(right) ? null : 'Open a folder in both panels'
}

/**
 * Everything a side holds, whatever its quick filter hides: comparing the
 * filtered rows would call every hidden file "only on the other side" and
 * offer to copy over it.
 */
export function compareListing(side: CompareSide): Entry[] {
  return side.unfilteredEntries ?? side.entries
}

/**
 * The entries a sync from `source` to `dest` may copy: only when both sides
 * are folders, and only rows of the source listing with those names.
 */
export function syncSourceEntries(source: CompareSide, dest: CompareSide, names: readonly string[]): Entry[] {
  if (compareBlocker(source, dest)) return []
  const wanted = new Set(names)
  return compareListing(source).filter((e) => wanted.has(e.name))
}

/** Size as the panels show it: bytes below 10 MB, then MB/GB; folders are <DIR>. */
function sizeCell(size: number, isContainer: boolean): string {
  if (size < 0 && !isContainer) return '-'
  if (isContainer) return size > 0 ? formatCompactSize(size) : '<DIR>'
  return formatCompactSize(size)
}

const STATUS_TEXT: Record<CompareStatus, string> = {
  equal: '=',
  'newer-left': '\u2190 newer',
  'newer-right': 'newer \u2192',
  'only-left': '\u2190 only',
  'only-right': 'only \u2192',
  differs: '\u2260 differs',
  checking: '\u2026',
  unknown: '?'
}

const STATUS_TITLE: Partial<Record<CompareStatus, string>> = {
  equal: 'Same on both sides',
  differs: 'The contents differ — open the folder on both sides and compare again',
  checking: 'Comparing the folder contents…',
  unknown: 'This folder could not be read on one of the sides'
}

const SYNC_PREVIEW = 12

export function DirCompare({
  leftPath,
  rightPath,
  leftEntries,
  rightEntries,
  onClose,
  onSyncLeftToRight,
  onSyncRightToLeft
}: DirCompareProps): React.JSX.Element {
  const [showEqual, setShowEqual] = useState(true)
  const [folders, setFolders] = useState<FolderVerdicts>({})
  const [pendingSync, setPendingSync] = useState<{ to: 'right' | 'left'; names: string[] } | null>(null)

  // Folders that exist on both sides are compared recursively: a folder is
  // only "=" when its whole tree matches.
  useEffect(() => {
    const rightByName = new Map(rightEntries.map((e) => [e.name, e]))
    const pairs = leftEntries
      .filter((l) => l.isContainer && rightByName.get(l.name)?.isContainer)
      .map((l) => ({ name: l.name, left: l, right: rightByName.get(l.name)! }))
    if (pairs.length === 0) return
    const store = usePanelStore.getState()
    const leftPlugin = store.getActiveTab('left').pluginId
    const rightPlugin = store.getActiveTab('right').pluginId
    let stale = false
    void (async () => {
      for (const pair of pairs) {
        let verdict: 'equal' | 'differs' | 'unknown'
        try {
          const [l, r] = await Promise.all([
            window.api.util.enumerateFiles(leftPlugin, [pair.left.id], ''),
            window.api.util.enumerateFiles(rightPlugin, [pair.right.id], '')
          ])
          // A part the scan could not read is not known to be equal.
          const unreadable = [...l, ...r].some((i) => !!(i as { scanError?: string }).scanError)
          verdict = unreadable ? 'unknown' : sameTree(l, r) ? 'equal' : 'differs'
        } catch {
          verdict = 'unknown'
        }
        if (stale) return
        setFolders((prev) => ({ ...prev, [pair.name]: verdict }))
      }
    })()
    return () => {
      stale = true
    }
  }, [leftEntries, rightEntries])

  const items = useMemo(
    () => compareEntries(leftEntries, rightEntries, folders),
    [leftEntries, rightEntries, folders]
  )

  const filtered = useMemo(
    () => (showEqual ? items : items.filter((i) => i.status !== 'equal')),
    [items, showEqual]
  )

  const stats = useMemo(() => {
    let equal = 0, newerLeft = 0, newerRight = 0, onlyLeft = 0, onlyRight = 0, differs = 0
    for (const i of items) {
      switch (i.status) {
        case 'equal': equal++; break
        case 'newer-left': newerLeft++; break
        case 'newer-right': newerRight++; break
        case 'only-left': onlyLeft++; break
        case 'only-right': onlyRight++; break
        case 'differs': differs++; break
      }
    }
    return { equal, newerLeft, newerRight, onlyLeft, onlyRight, differs, total: items.length }
  }, [items])

  // Sync never starts copying on one click: it first shows what would be
  // copied and waits for a yes.
  const askSync = useCallback(
    (to: 'right' | 'left') => {
      const wanted: CompareStatus[] =
        to === 'right' ? ['only-left', 'newer-left'] : ['only-right', 'newer-right']
      setPendingSync({ to, names: items.filter((i) => wanted.includes(i.status)).map((i) => i.name) })
    },
    [items]
  )

  const confirmSync = useCallback(() => {
    if (!pendingSync || pendingSync.names.length === 0) return
    if (pendingSync.to === 'right') onSyncLeftToRight(pendingSync.names)
    else onSyncRightToLeft(pendingSync.names)
    setPendingSync(null)
  }, [pendingSync, onSyncLeftToRight, onSyncRightToLeft])

  // Esc backs out of the confirmation first, then closes the dialog.
  const escape = useCallback(() => {
    if (pendingSync) setPendingSync(null)
    else onClose()
  }, [pendingSync, onClose])

  const getRowClass = (status: CompareStatus): string => {
    switch (status) {
      case 'newer-left': return styles.rowNewer
      case 'newer-right': return styles.rowOlder
      case 'only-left': return styles.rowOnlyLeft
      case 'only-right': return styles.rowOnlyRight
      case 'differs': return styles.rowDiffers
      default: return styles.rowEqual
    }
  }

  const syncTarget = pendingSync?.to === 'right' ? rightPath : leftPath

  return (
    <Modal
      id="dir-compare"
      title="Compare Directories"
      onClose={escape}
      dialogStyle={{ width: '80vw', maxHeight: '80vh' }}
      bodyStyle={{ padding: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      footer={
        <>
          {/* rtl + bdi: each path is cut from the LEFT, so the folder names stay readable */}
          <span className={styles.pathFooter} title={`Left: ${leftPath}\nRight: ${rightPath}`}>
            <span className={styles.pathSide}>
              <bdi>Left: {leftPath}</bdi>
            </span>
            <span className={styles.pathSide}>
              <bdi>Right: {rightPath}</bdi>
            </span>
          </span>
          <button className={`${dialogStyles.btn} ${dialogStyles.btnPrimary}`} onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className={`${styles.compareDialog} ${styles.compareBody}`}>
        <div className={styles.toolbar}>
          <button
            className={`${styles.toolBtn} ${showEqual ? '' : styles.toolBtnActive}`}
            onClick={() => setShowEqual(!showEqual)}
          >
            {showEqual ? 'Hide Equal' : 'Show All'}
          </button>
          <button className={styles.toolBtn} onClick={() => askSync('right')}>
            Sync newer/missing →
          </button>
          <button className={styles.toolBtn} onClick={() => askSync('left')}>
            ← Sync newer/missing
          </button>

          <div className={styles.legend}>
            <span className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: 'var(--compare-newer)' }} /> Newer
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: 'var(--compare-older)' }} /> Older
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: 'var(--compare-only-left)' }} /> Left only
            </span>
            <span className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: 'var(--compare-only-right)' }} /> Right only
            </span>
          </div>
        </div>

        {pendingSync && (
          <div className={styles.syncConfirm} role="alertdialog" aria-label="Confirm sync">
            {pendingSync.names.length === 0 ? (
              <>
                <span className={styles.syncText}>
                  Nothing to copy to the {pendingSync.to} — it already has every newer or missing item.
                </span>
                <button autoFocus className={styles.toolBtn} onClick={() => setPendingSync(null)}>
                  OK
                </button>
              </>
            ) : (
              <>
                <div className={styles.syncText}>
                  <div>
                    Copy {pendingSync.names.length} item{pendingSync.names.length === 1 ? '' : 's'} to the{' '}
                    {pendingSync.to} panel ({syncTarget})? Older files there will be replaced.
                  </div>
                  <div className={styles.syncNames}>
                    {pendingSync.names.slice(0, SYNC_PREVIEW).join(', ')}
                    {pendingSync.names.length > SYNC_PREVIEW
                      ? ` … and ${pendingSync.names.length - SYNC_PREVIEW} more`
                      : ''}
                  </div>
                  {stats.differs > 0 && (
                    <div className={styles.syncNote}>
                      {stats.differs} folder{stats.differs === 1 ? '' : 's'} with different contents{' '}
                      {stats.differs === 1 ? 'is' : 'are'} not touched — open and compare{' '}
                      {stats.differs === 1 ? 'it' : 'them'} separately.
                    </div>
                  )}
                </div>
                <button
                  autoFocus
                  className={`${dialogStyles.btn} ${dialogStyles.btnPrimary}`}
                  onClick={confirmSync}
                >
                  Copy {pendingSync.names.length} item{pendingSync.names.length === 1 ? '' : 's'}
                </button>
                <button
                  className={`${dialogStyles.btn} ${dialogStyles.btnSecondary}`}
                  onClick={() => setPendingSync(null)}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        )}

        <div className={styles.stats}>
          <span>Total: {stats.total}</span>
          <span>Equal: {stats.equal}</span>
          <span style={{ color: 'var(--compare-newer)' }}>Newer left: {stats.newerLeft}</span>
          <span style={{ color: 'var(--compare-older)' }}>Newer right: {stats.newerRight}</span>
          <span style={{ color: 'var(--compare-only-left)' }}>Only left: {stats.onlyLeft}</span>
          <span style={{ color: 'var(--compare-only-right)' }}>Only right: {stats.onlyRight}</span>
          {stats.differs > 0 && <span>Different folders: {stats.differs}</span>}
        </div>

        <div className={styles.tableScroll}>
          <table className={styles.compareTable}>
            <thead>
              <tr>
                <th style={{ width: '30%' }}>Name</th>
                <th style={{ width: '10%' }}>Status</th>
                <th className={styles.sizeCell} style={{ width: '12%' }}>Left Size</th>
                <th style={{ width: '15%' }}>Left Date</th>
                <th className={styles.sizeCell} style={{ width: '12%' }}>Right Size</th>
                <th style={{ width: '15%' }}>Right Date</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => (
                <tr key={item.name} className={getRowClass(item.status)}>
                  <td>
                    {item.isContainer ? <EntryIcon hint="folder" /> : <EntryIcon hint="file" />}{' '}
                    {item.name}
                  </td>
                  <td className={styles.statusCell} title={STATUS_TITLE[item.status]}>
                    {STATUS_TEXT[item.status]}
                  </td>
                  <td className={styles.sizeCell}>
                    {item.status === 'only-right' ? '-' : sizeCell(item.leftSize, item.isContainer)}
                  </td>
                  <td>{item.leftDate > 0 ? formatDate(item.leftDate) : '-'}</td>
                  <td className={styles.sizeCell}>
                    {item.status === 'only-left' ? '-' : sizeCell(item.rightSize, item.isContainer)}
                  </td>
                  <td>{item.rightDate > 0 ? formatDate(item.rightDate) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}
