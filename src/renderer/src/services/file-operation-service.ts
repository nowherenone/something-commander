import {
  useOperationsStore,
  type OverwritePolicy,
  type FileItem,
  type FileOperation,
  type OperationFailure
} from '../stores/operations-store'
import { usePanelStore } from '../stores/panel-store'
import { useSettingsStore } from '../stores/settings-store'
import { friendlyFileError } from '../utils/error-messages'
import { stripErrorPrefixes } from '../utils/friendly-error'
import { isArchivePath, toArchivePathForInternalFile } from '../utils/archive-path'
import { splitPathTail } from '../utils/entry-helpers'
import { supportsTrash } from '../utils/trash'
import { showToast } from '../components/layout/Toast'
import type { OperationRequest } from '@shared/types'
import {
  ARCHIVE_PLUGIN_ID,
  canonicalDirLocation,
  joinLocation,
  locationStyle,
  relativeSegments,
  splitArchiveId,
  splitLocation
} from '@shared/location-id'

/**
 * Enumerated item as the executor works with it: the store's FileItem plus
 * what the plugin layer / validation attach.
 */
type WorkItem = FileItem & {
  /** A symbolic link to copy / move as ONE link (never followed) — see local enumerate. */
  isSymlink?: boolean
  /** The scan could not read this item (or this folder's listing): it fails on its own. */
  scanError?: string
  /** Why this item cannot be placed at the destination; it is failed, not copied. */
  destError?: string
}

const SAME_FILE_ERROR = 'Source and destination are the same file'

/**
 * One line a person can act on. IPC rejections arrive wrapped as
 * "Error invoking remote method 'ops:enumerateFiles': Error: …" — that
 * wrapper is never shown.
 */
function describeError(raw: string): string {
  return friendlyFileError(stripErrorPrefixes(raw || '') || raw || '')
}

/** Words for an operation, by what the user asked for (pack / unpack run as a copy). */
export function operationLabels(op: Pick<FileOperation, 'type' | 'kind'>): {
  doing: string
  done: string
  noun: string
} {
  if (op.type === 'delete') return { doing: 'Deleting', done: 'Deleted', noun: 'Delete' }
  if (op.type === 'move') return { doing: 'Moving', done: 'Moved', noun: 'Move' }
  if (op.kind === 'pack') return { doing: 'Packing', done: 'Packed', noun: 'Pack' }
  if (op.kind === 'unpack') return { doing: 'Unpacking', done: 'Unpacked', noun: 'Unpack' }
  return { doing: 'Copying', done: 'Copied', noun: 'Copy' }
}

/**
 * Completion toast text. Skipped files are never counted as done: "Skip All"
 * on eight conflicts is "Nothing copied — 8 skipped", not "Copied 8 files".
 */
export function completionMessage(
  labels: { done: string; noun: string },
  doneCount: number,
  skipped: number,
  unit: 'file' | 'item' = 'file'
): string {
  const plural = (n: number): string => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (doneCount > 0) {
    return `${labels.done} ${plural(doneCount)}${skipped > 0 ? `, ${skipped} skipped` : ''}`
  }
  if (skipped > 0) return `Nothing ${labels.done.toLowerCase()} — ${skipped} skipped`
  return `${labels.noun} complete`
}

/**
 * Total Commander unmarks what it has copied. Called after a copy / pack that
 * finished with nothing failed or skipped: every panel whose selection holds
 * one of the operation's sources is cleared.
 */
function clearSourceSelection(op: Pick<FileOperation, 'sourceEntries'>): void {
  const ids = new Set(op.sourceEntries.map((e) => e.id))
  const panels = usePanelStore.getState() as unknown as {
    getActiveTab?: (p: 'left' | 'right') => { selectedEntryIds?: Set<string> } | undefined
    clearSelection?: (p: 'left' | 'right') => void
    deselectAll?: (p: 'left' | 'right') => void
  }
  for (const panelId of ['left', 'right'] as const) {
    let selected: Set<string> | undefined
    try {
      selected = panels.getActiveTab?.(panelId)?.selectedEntryIds
    } catch {
      selected = undefined
    }
    if (!selected || selected.size === 0) continue
    let hit = false
    for (const id of selected) {
      if (ids.has(id)) {
        hit = true
        break
      }
    }
    if (!hit) continue
    if (panels.clearSelection) panels.clearSelection(panelId)
    else panels.deselectAll?.(panelId)
  }
}

/**
 * Runs file operations end-to-end (enumerate → copy/move/delete per file →
 * refresh panels). Lives as a plain module so the React hook stays small and
 * testing doesn't need a component tree.
 */

// Shared promise used by the "ask"-policy overwrite prompt. The dialog
// surfaces the decision; the executor blocks here until the user picks.
type OverwriteDecision = 'overwrite' | 'skip' | 'rename' | 'cancel'
let overwriteResolve: ((action: OverwriteDecision) => void) | null = null
/** New name carried alongside a 'rename' decision (F-13). */
let overwriteRenameValue: string | null = null
/** Active IPC transfer id so cancel can tear down main-process streams. */
let currentTransferId: string | null = null

/** Latest in-flight copy progress for the op dialog (updated by poll + events). */
let liveTransferProgress: {
  opId: string
  transferId: string
  bytes: number
  total: number
  fileName: string
} | null = null

/** Read by OperationDialog every frame — does not depend on zustand identity. */
export function getLiveTransferProgress(): typeof liveTransferProgress {
  return liveTransferProgress
}

function setLiveTransferProgress(
  update: Partial<NonNullable<typeof liveTransferProgress>> & { opId: string }
): void {
  liveTransferProgress = {
    opId: update.opId,
    transferId: update.transferId ?? liveTransferProgress?.transferId ?? '',
    bytes: update.bytes ?? liveTransferProgress?.bytes ?? 0,
    total: update.total ?? liveTransferProgress?.total ?? 0,
    fileName: update.fileName ?? liveTransferProgress?.fileName ?? ''
  }
}

export function resolveOverwriteAction(
  action: 'overwrite' | 'skip' | 'overwrite-all' | 'skip-all' | 'rename',
  newName?: string
): void {
  const store = useOperationsStore.getState()
  const current = store.operations.find((op) => op.status === 'running')
  if (!current) return

  if (action === 'overwrite-all') {
    store.updateOperation(current.id, { overwritePolicy: 'overwrite-all', overwritePrompt: null })
    overwriteResolve?.('overwrite')
  } else if (action === 'skip-all') {
    store.updateOperation(current.id, { overwritePolicy: 'skip-all', overwritePrompt: null })
    overwriteResolve?.('skip')
  } else if (action === 'rename') {
    const name = (newName || '').trim()
    if (!name) return // nothing to rename to — keep the prompt up
    overwriteRenameValue = name
    store.updateOperation(current.id, { overwritePrompt: null })
    overwriteResolve?.('rename')
  } else {
    store.updateOperation(current.id, { overwritePrompt: null })
    overwriteResolve?.(action)
  }
  overwriteResolve = null
}

/** Read + clear the pending rename target after a 'rename' decision. */
function consumeOverwriteRenameValue(): string | null {
  const v = overwriteRenameValue
  overwriteRenameValue = null
  return v
}

/**
 * Called when the user cancels an operation. Marks store status via the store,
 * aborts any in-flight stream copy in main, and unblocks overwrite waits so
 * the executor can exit and the queue can advance.
 */
export function notifyOperationCancelled(opId: string): void {
  const store = useOperationsStore.getState()
  const op = store.operations.find((o) => o.id === opId)
  if (op?.overwritePrompt) {
    store.updateOperation(opId, { overwritePrompt: null })
  }
  // Unblock waitForOverwriteDecision if the executor is parked on a prompt
  if (overwriteResolve) {
    overwriteResolve('cancel')
    overwriteResolve = null
  }
  const transferId = currentTransferId
  if (transferId) {
    void window.api.util.cancelStreamCopy?.(transferId)
  }
}

function waitForOverwriteDecision(): Promise<OverwriteDecision> {
  return new Promise((resolve) => {
    overwriteResolve = resolve
  })
}

function isCancelled(opId: string): boolean {
  const op = useOperationsStore.getState().operations.find((o) => o.id === opId)
  return !op || op.status === 'cancelled'
}

function newTransferId(): string {
  return `xfer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Files larger than this (or a single-file archive) use stream-copy instead of bulk
 * extract. Bulk extract's mid-file progress IPC has been unreliable in the UI for
 * large single members; stream-copy + dest-size polling is the path that actually
 * moves the bar.
 */
export const BULK_EXTRACT_MAX_FILE_BYTES = 8 * 1024 * 1024

/** Whether whole-archive unpack should use one-shot bulk extract (many small files). */
export function shouldUseBulkArchiveExtract(fileList: FileItem[]): boolean {
  const files = fileList.filter((f) => !f.isDirectory)
  if (files.length <= 1) return false
  if (files.some((f) => f.size >= BULK_EXTRACT_MAX_FILE_BYTES)) return false
  return true
}

/**
 * Poll transfer progress while streamCopyFile runs.
 *
 * Primary: main-process counter via getStreamCopyProgress(transferId) — updated
 * every 256KB piece even when webContents.send progress events stall.
 * Fallback: local dest file size via getFileInfo (if path is a real file).
 */
export function startTransferProgressPoll(
  opId: string,
  opts: {
    transferId: string
    destPath?: string
    destPluginId?: string
    expectedSize: number
    fileName?: string
    intervalMs?: number
  }
): () => void {
  const intervalMs = opts.intervalMs ?? 50
  let stopped = false
  let lastBytes = 0
  let inFlight = false

  setLiveTransferProgress({
    opId,
    transferId: opts.transferId,
    bytes: 0,
    total: opts.expectedSize,
    fileName: opts.fileName || ''
  })

  const apply = (bytes: number): void => {
    if (stopped || bytes < lastBytes) return
    lastBytes = bytes
    setLiveTransferProgress({
      opId,
      transferId: opts.transferId,
      bytes,
      total: opts.expectedSize,
      fileName: opts.fileName || ''
    })
    const update: { currentFileCopied: number; currentFileSize?: number } = {
      currentFileCopied: bytes
    }
    if (opts.expectedSize > 0) update.currentFileSize = opts.expectedSize
    useOperationsStore.getState().updateOperation(opId, update)
  }

  const tick = async (): Promise<void> => {
    if (stopped || isCancelled(opId) || inFlight) return
    inFlight = true
    try {
      let bytes = 0
      try {
        if (typeof window.api.util.getStreamCopyProgress === 'function') {
          bytes = await window.api.util.getStreamCopyProgress(opts.transferId)
        }
      } catch {
        /* channel missing until full restart */
      }
      // Fallback: dest file growing on disk
      if (bytes <= 0 && opts.destPath && !isArchivePath(opts.destPath)) {
        try {
          const info = await window.api.plugins.statEntry(opts.destPluginId || 'local-filesystem', opts.destPath)
          if (info && !info.isDirectory) bytes = info.size
        } catch {
          /* dest may not exist yet */
        }
      }
      if (!stopped) apply(bytes)
    } finally {
      inFlight = false
    }
  }

  const timer = setInterval(() => {
    void tick()
  }, intervalMs)
  void tick()

  return () => {
    stopped = true
    clearInterval(timer)
    if (liveTransferProgress?.opId === opId) {
      liveTransferProgress = null
    }
  }
}

/** @deprecated use startTransferProgressPoll */
export function startLocalDestProgressPoll(
  opId: string,
  destPath: string,
  expectedSize: number,
  intervalMs = 100
): () => void {
  return startTransferProgressPoll(opId, {
    transferId: '',
    destPath,
    expectedSize,
    intervalMs
  })
}

/**
 * Append a per-file failure to the operation (F-07). Failures accumulate in
 * `op.failures` instead of overwriting a single error field.
 */
function recordFailure(
  opId: string,
  failures: OperationFailure[],
  name: string,
  rawMessage: string
): OperationFailure[] {
  const next = [...failures, { name, message: rawMessage }]
  useOperationsStore.getState().updateOperation(opId, { failures: next })
  return next
}

/**
 * Overwrite policy with the Settings ▸ Behavior "Confirm before overwrite"
 * switch applied (F-10): when the switch is off, an undecided ('ask') policy
 * resolves to overwrite-all without prompting. Every overwrite site goes
 * through this helper so the setting can't be honored on one path but not
 * another (it previously reached only the streaming copy loop).
 */
function effectiveOverwritePolicy(opId: string): OverwritePolicy {
  const op = useOperationsStore.getState().operations.find((o) => o.id === opId)
  const policy = op?.overwritePolicy || 'ask'
  if (policy !== 'ask') return policy
  if (useSettingsStore.getState().confirmOverwrite) return 'ask'
  const resolved: OverwritePolicy = 'overwrite-all'
  useOperationsStore.getState().updateOperation(opId, { overwritePolicy: resolved })
  return resolved
}

/** Terminal state for an op that finished with per-file failures. */
function finishWithFailures(
  opId: string,
  okCount: number,
  verb: string
): void {
  const store = () => useOperationsStore.getState()
  const op = store().operations.find((o) => o.id === opId)
  if (!op) return
  const failedCount = op.failures.length

  if (okCount === 0) {
    // Nothing succeeded — a hard error with the friendliest headline. The
    // count is what the user selected (3 items), not the number of files
    // and folders found inside them.
    const headline = describeError(op.failures[0]?.message || 'Operation failed')
    const selectedCount = op.sourceEntries.length
    store().updateOperation(opId, {
      status: 'error',
      error:
        selectedCount > 1
          ? `All ${selectedCount} items failed. ${headline}`
          : headline
    })
    return
  }

  // Partial success: keep the dialog up for review instead of auto-dismissing.
  store().updateOperation(opId, {
    status: 'done',
    error: `${verb} ${okCount} item${okCount === 1 ? '' : 's'}, but ${failedCount} failed — see details.`
  })
  showToast(`${verb} ${okCount}, ${failedCount} failed`, {
    variant: 'warning',
    duration: 5000
  })
}

async function executeDelete(opId: string, op: ReturnType<typeof useOperationsStore.getState>['operations'][number]): Promise<void> {
  const store = () => useOperationsStore.getState()

  try {
    store().updateOperation(opId, {
      status: 'running',
      totalFiles: op.sourceEntries.length,
      totalBytes: 0,
      startTime: Date.now(),
      currentFile: '',
      processedFiles: 0,
      processedBytes: 0,
      failures: []
    })

    // F8 sends local files to the trash; Shift+Delete (op.permanent) and
    // plugins without a trash delete for good.
    const toTrash = !op.permanent && supportsTrash(op.sourcePluginId)
    let failures: OperationFailure[] = []
    for (let i = 0; i < op.sourceEntries.length; i++) {
      if (isCancelled(opId)) break
      const entry = op.sourceEntries[i]
      store().updateOperation(opId, {
        currentFile: entry.name,
        processedFiles: i,
        currentFileNumber: i + 1
      })
      try {
        const result = await window.api.plugins.executeOperation(op.sourcePluginId, {
          op: 'delete',
          entries: [entry],
          ...(toTrash ? { toTrash: true } : {})
        })
        if (!result.success) {
          // Keep going — one locked file must not strand the rest (same
          // continue-past-failure policy as copy/move).
          failures = recordFailure(
            opId,
            failures,
            entry.name,
            result.errors?.[0]?.message || 'Delete failed'
          )
        }
      } catch (err) {
        failures = recordFailure(opId, failures, entry.name, String(err))
      }
    }

    await usePanelStore.getState().refresh('left')
    await usePanelStore.getState().refresh('right')

    const final = store().operations.find((o) => o.id === opId)
    if (!final || isCancelled(opId)) return
    const okCount = op.sourceEntries.length - failures.length
    if (failures.length > 0) {
      finishWithFailures(opId, okCount, toTrash ? 'Trashed' : 'Deleted')
      return
    }
    store().updateOperation(opId, { status: 'done', processedFiles: okCount })
    // Every selected item was deleted (failures returned above).
    const count = okCount
    const what = `${count} item${count === 1 ? '' : 's'}`
    showToast(toTrash ? `Moved ${what} to the trash` : `Deleted ${what}`, {
      variant: 'success',
      duration: 3500
    })
    store().removeOperation(opId)
  } catch (err) {
    // Top-level safety net for delete
    const current = store().operations.find((o) => o.id === opId)
    if (current && current.status !== 'error' && current.status !== 'cancelled') {
      store().updateOperation(opId, { status: 'error', error: describeError(String(err)) })
    }
  }
}

/** True when `child` lies strictly inside directory `dir` (any separator). */
export function isInsideDir(child: string, dir: string): boolean {
  if (!child.startsWith(dir) || child.length <= dir.length) return false
  const last = dir[dir.length - 1]
  if (last === '/' || last === '\\' || last === ':') return true
  const next = child[dir.length]
  return next === '/' || next === '\\'
}

/**
 * Source directories that are safe to remove after a move: every enumerated
 * file under them was moved. Returned deepest-first.
 */
export function movableSourceDirs(
  fileList: FileItem[],
  movedSources: Set<string>,
  keptDirs: ReadonlySet<string> = new Set()
): FileItem[] {
  const leftBehind = fileList.filter((f) => !f.isDirectory && !movedSources.has(f.sourcePath))
  const kept = [...keptDirs]
  return fileList
    .filter((f) => f.isDirectory)
    .filter((dir) => !leftBehind.some((f) => isInsideDir(f.sourcePath, dir.sourcePath)))
    // `keptDirs`: source directories whose destination counterpart could not
    // be created (or IS the source). They, and every ancestor, stay.
    .filter(
      (dir) => !kept.some((k) => k === dir.sourcePath || isInsideDir(k, dir.sourcePath))
    )
    .reverse()
}

/**
 * Split a destination entry id into (directory id, file name) for the
 * destination plugin's writeFromStream.
 *
 * The split depends on WHICH plugin owns the destination, never on whether
 * the id happens to contain `::` — sftp (`user@host:22::/dir/a.txt`) and s3
 * (`conn::pre/fix/a.txt`) ids contain it too and are not archives.
 */
export function splitDestPathForCopy(
  destPath: string,
  relativePath: string,
  destPluginId?: string
): {
  destDir: string
  destFileName: string
} {
  if (destPluginId && locationStyle(destPluginId)) {
    const { parent, name } = splitLocation(destPluginId, destPath)
    return { destDir: parent || destPath, destFileName: name || relativePath }
  }
  // Unknown (third-party) plugin: keep the historical heuristic.
  if (isArchivePath(destPath)) {
    const parts = toArchivePathForInternalFile(destPath)
    return {
      destDir: parts.destDir,
      destFileName: parts.destFileName || relativePath
    }
  }
  const { parent, name } = splitPathTail(destPath)
  return { destDir: parent || destPath, destFileName: name || relativePath }
}

/**
 * Destination ids for an enumerated list, rebuilt from each item's
 * relativePath with the DESTINATION plugin's id grammar. A source plugin's
 * enumerateFiles is only handed a directory string — it cannot know whether
 * that directory is an S3 prefix (needs a trailing `/`), an sftp path, or a
 * Windows folder — so the ids it fabricates are not trusted for built-ins.
 */
export function rebaseDestPaths(
  fileList: FileItem[],
  destPluginId: string,
  destLocationId: string
): FileItem[] {
  const builtIn = !!locationStyle(destPluginId)
  return fileList.map((item): WorkItem => {
    // A relative path that would escape the destination (`..`), or a name the
    // destination cannot represent, fails THAT item — it is never silently
    // restructured, and it never aborts the rest of the operation.
    try {
      relativeSegments(item.relativePath)
      if (!builtIn) {
        if (!item.destPath) throw new Error(`"${item.relativePath}" cannot be placed at the destination`)
        return item
      }
      return {
        ...item,
        destPath: joinLocation(destPluginId, destLocationId, item.relativePath, item.isDirectory)
      }
    } catch (err) {
      return { ...item, destError: err instanceof Error ? err.message : String(err) }
    }
  })
}

/** Sibling id of `destPath` named `newName`, in the destination plugin's grammar. */
function renameDestTail(destPath: string, newName: string, destPluginId?: string): string {
  if (destPluginId && locationStyle(destPluginId)) {
    const { parent } = splitLocation(destPluginId, destPath)
    return joinLocation(destPluginId, parent, newName)
  }
  const { parent } = splitPathTail(destPath)
  return parent ? joinLocalPath(parent, newName) : newName
}

/** True when every source is an archive root (path::) — Alt+F9 unpack style. */
function isWholeArchiveSource(entries: { id: string }[]): boolean {
  // Split with the shared codec: a remote (`sftp:conn::/x.zip::`) or nested
  // archive ref contains `::` before the archive boundary.
  return (
    entries.length > 0 &&
    entries.every((e) => e.id.endsWith('::') && splitArchiveId(e.id)[1] === '')
  )
}

function archivePathFromRootId(id: string): string {
  return id.endsWith('::') ? splitArchiveId(id)[0] : id
}

/**
 * Bulk-extract whole archives to the local filesystem with per-entry progress.
 * Returns true if the operation was handled (caller should not stream-copy).
 * Returns false to fall back to per-file streaming (e.g. partial skips).
 */
async function tryBulkArchiveExtract(
  opId: string,
  op: ReturnType<typeof useOperationsStore.getState>['operations'][number],
  fileList: FileItem[],
  totalFiles: number,
  totalBytes: number
): Promise<boolean> {
  if (
    op.type !== 'copy' ||
    op.sourcePluginId !== 'archive' ||
    op.destinationPluginId !== 'local-filesystem' ||
    !isWholeArchiveSource(op.sourceEntries)
  ) {
    return false
  }

  // Single large member (or any large file) → fall through to stream-copy so the
  // dialog gets mid-file progress via dest-size polling. Bulk is only a win when
  // progress-by-file-count is enough (many small files).
  if (!shouldUseBulkArchiveExtract(fileList)) {
    return false
  }

  const store = () => useOperationsStore.getState()

  // Resolve overwrites up front — bulk extract can't skip individual members.
  const skipPaths = new Set<string>()
  for (const item of fileList) {
    if (item.isDirectory) continue
    if (isCancelled(opId)) {
      store().updateOperation(opId, { status: 'cancelled' })
      return true
    }
    const exists = await window.api.plugins.exists(op.destinationPluginId || 'local-filesystem', item.destPath)
    if (!exists) continue

    const policy: OverwritePolicy = effectiveOverwritePolicy(opId)

    if (policy === 'skip-all') {
      skipPaths.add(item.destPath)
      continue
    }
    if (policy === 'overwrite-all') continue

    if (policy === 'ask') {
      const destInfo = await window.api.plugins.statEntry(op.destinationPluginId || 'local-filesystem', item.destPath)
      store().updateOperation(opId, {
        overwritePrompt: {
          sourcePath: item.sourcePath,
          sourceName: item.relativePath,
          sourceSize: item.size,
          sourceDate: 0,
          destPath: item.destPath,
          destSize: destInfo?.size || 0,
          destDate: destInfo?.modifiedAt || 0
        }
      })
      const decision = await waitForOverwriteDecision()
      if (decision === 'cancel' || isCancelled(opId)) {
        store().updateOperation(opId, { status: 'cancelled' })
        return true
      }
      // 'rename' can't be applied per-member in one bulk pass — treat it as a
      // skip so the op falls back to per-file streaming, which supports it.
      if (decision === 'skip' || decision === 'rename') skipPaths.add(item.destPath)
    }
  }

  // Partial skip → per-file stream path (bulk extract would still write skipped files).
  if (skipPaths.size > 0) return false

  let baseFiles = 0
  let baseBytes = 0

  try {
    for (const entry of op.sourceEntries) {
      if (isCancelled(opId)) {
        store().updateOperation(opId, { status: 'cancelled' })
        return true
      }
      const archivePath = archivePathFromRootId(entry.id)
      store().updateOperation(opId, {
        currentFile: `Extracting ${archivePath.split(/[\\/]/).pop() || archivePath}...`,
        currentFileCopied: 0,
        currentFileSize: 0
      })

      // Whole-archive unpack via archive plugin copy — not bare util.extractFromArchive.
      const result = await window.api.plugins.executeOperation('archive', {
        op: 'copy',
        sourceEntries: [entry],
        destinationLocationId: op.destinationLocationId,
        destinationPluginId: op.destinationPluginId
      })
      if (!result.success) {
        // Record the failure per source archive so the dialog's expandable
        // detail list has it, then stop with a friendly headline (F-07).
        const rawMessage = result.errors?.[0]?.message || `Failed to extract ${archivePath}`
        recordFailure(opId, [], entry.name, rawMessage)
        store().updateOperation(opId, {
          status: 'error',
          error: describeError(rawMessage)
        })
        return true
      }

      // Advance base counters by this archive's share of the enumerated list.
      const archiveFiles = fileList.filter(
        (f) => !f.isDirectory && f.sourcePath.startsWith(archivePath + '::')
      )
      baseFiles += archiveFiles.length
      baseBytes += archiveFiles.reduce((s, f) => s + f.size, 0)
      store().updateOperation(opId, {
        processedFiles: Math.min(totalFiles, baseFiles),
        processedBytes: Math.min(totalBytes, baseBytes)
      })
    }
  } catch (err) {
    store().updateOperation(opId, {
      status: 'error',
      error: describeError(String(err))
    })
    return true
  }

  await usePanelStore.getState().refresh('left')
  await usePanelStore.getState().refresh('right')

  const finalOp = store().operations.find((o) => o.id === opId)
  if (finalOp && finalOp.status !== 'error' && finalOp.status !== 'cancelled') {
    store().updateOperation(opId, {
      status: 'done',
      processedFiles: totalFiles,
      processedBytes: totalBytes
    })
    showToast(completionMessage(operationLabels({ type: 'copy', kind: 'unpack' }), totalFiles, 0), {
      variant: 'success',
      duration: 3500
    })
  }
  if (finalOp && (finalOp.status === 'done' || finalOp.status === 'running')) {
    store().removeOperation(opId)
  }
  return true
}

/** Join parent + name using the separator already present in parent (Windows/Unix). */
function joinLocalPath(parent: string, name: string): string {
  const sep = parent.includes('\\') ? '\\' : '/'
  return parent.replace(/[/\\]+$/, '') + sep + name
}

/**
 * Apply optional single-file rename from the confirm dialog onto enumerated items.
 * Only rewrites the top-level file when destinationFileName is set.
 */
export function applyDestinationFileName(
  fileList: FileItem[],
  destinationFileName: string | undefined,
  destPluginId?: string
): FileItem[] {
  if (!destinationFileName) return fileList
  const idx = fileList.findIndex((f) => !f.isDirectory)
  if (idx < 0) return fileList
  const item = fileList[idx]
  const newDest = renameDestTail(item.destPath, destinationFileName, destPluginId)
  const next = fileList.slice()
  next[idx] = {
    ...item,
    destPath: newDest,
    relativePath: destinationFileName
  }
  return next
}

/**
 * Same-volume local move via plugin executeOperation (rename/move), not bare util.moveSingleFile.
 * Returns true if the op was fully handled (caller must not continue).
 */
async function tryLocalFsRenameMove(
  opId: string,
  op: ReturnType<typeof useOperationsStore.getState>['operations'][number]
): Promise<boolean> {
  if (op.type !== 'move') return false
  if (op.sourcePluginId !== 'local-filesystem' || op.destinationPluginId !== 'local-filesystem') {
    return false
  }
  if (isArchivePath(op.destinationLocationId)) return false
  if (op.sourceEntries.some((e) => isArchivePath(e.id))) return false

  const store = () => useOperationsStore.getState()
  const entries = op.sourceEntries

  // A folder landing on an existing folder must MERGE, not replace it — a bare
  // rename would need the destination deleted first, losing whatever only
  // lives there. Hand those moves to the per-file path, which merges.
  for (const entry of entries) {
    if (!entry.isContainer) continue
    const name = op.destinationFileName && entries.length === 1 ? op.destinationFileName : entry.name
    const clash = await window.api.plugins.exists(
      'local-filesystem',
      joinLocalPath(op.destinationLocationId, name)
    )
    if (clash) return false
  }

  const totalBytes = entries.reduce((s, e) => s + Math.max(0, e.size || 0), 0)

  store().updateOperation(opId, {
    status: 'running',
    fileList: [],
    totalFiles: entries.length,
    totalBytes,
    startTime: Date.now(),
    currentFile: '',
    processedFiles: 0,
    processedBytes: 0,
    failures: []
  })

  let processedFiles = 0
  let processedBytes = 0
  let skipped = 0
  let fileNumber = 0
  let failures: OperationFailure[] = []

  for (const entry of entries) {
    if (isCancelled(opId)) {
      store().updateOperation(opId, { status: 'cancelled' })
      return true
    }

    let destName =
      op.destinationFileName && entries.length === 1 ? op.destinationFileName : entry.name
    let destPath = joinLocalPath(op.destinationLocationId, destName)
    // Set only once the user (or the overwrite policy) agreed to replace the
    // existing destination: the plugin refuses to rename onto a taken name
    // without it.
    let overwrite = false
    fileNumber++
    store().updateOperation(opId, {
      currentFile: destName,
      currentFileNumber: fileNumber,
      currentFileSize: Math.max(0, entry.size || 0),
      currentFileCopied: 0
    })

    try {
      const exists = await window.api.plugins.exists(op.destinationPluginId || 'local-filesystem', destPath)
      if (exists) {
        const policy: OverwritePolicy = effectiveOverwritePolicy(opId)

        if (policy === 'skip-all') {
          // A skipped item was not moved: it must not count as "Moved".
          skipped++
          store().updateOperation(opId, { currentFileCopied: 0 })
          continue
        }
        if (policy === 'ask') {
          const destInfo = await window.api.plugins.statEntry(op.destinationPluginId || 'local-filesystem', destPath)
          store().updateOperation(opId, {
            overwritePrompt: {
              sourcePath: entry.id,
              sourceName: entry.name,
              sourceSize: Math.max(0, entry.size || 0),
              sourceDate: entry.modifiedAt || 0,
              destPath,
              destSize: destInfo?.size || 0,
              destDate: destInfo?.modifiedAt || 0
            }
          })
          const decision = await waitForOverwriteDecision()
          if (decision === 'cancel' || isCancelled(opId)) {
            store().updateOperation(opId, { status: 'cancelled' })
            return true
          }
          if (decision === 'rename') {
            // Move under a new name — existing dest stays untouched (F-13).
            const newName = consumeOverwriteRenameValue()
            if (newName) {
              destName = newName
              destPath = joinLocalPath(op.destinationLocationId, newName)
              store().updateOperation(opId, { currentFile: newName })
            }
          } else if (decision === 'skip') {
            skipped++
            store().updateOperation(opId, { currentFileCopied: 0 })
            continue
          } else {
            // overwrite: the rename below replaces the existing file
            // atomically, so the old destination survives if the move fails.
            overwrite = true
          }
        } else {
          overwrite = true // overwrite-all
        }
      }

      // Plugin-scoped move: rename within dir, or move into dest parent (+ rename)
      const { parent: destParent, name: destBase } = splitPathTail(destPath)
      const srcParent = splitPathTail(entry.id).parent
      let result: { success: boolean; error?: string }
      if (srcParent === destParent || srcParent === (destParent || '')) {
        const ren = await window.api.plugins.executeOperation(op.sourcePluginId, {
          op: 'rename',
          entry,
          newName: destBase || entry.name,
          ...(overwrite ? { overwrite: true } : {})
        } as OperationRequest)
        result = { success: ren.success, error: ren.errors?.[0]?.message }
      } else {
        // One step, straight to the final name. (Move-then-rename went through
        // `<dest>/<source name>` and replaced an unrelated file of that name.)
        const mov = await window.api.plugins.executeOperation(op.sourcePluginId, {
          op: 'move',
          sourceEntries: [entry],
          destinationLocationId: destParent || op.destinationLocationId,
          destinationPluginId: op.destinationPluginId,
          ...(destBase && destBase !== entry.name ? { destinationName: destBase } : {}),
          ...(overwrite ? { overwrite: true } : {})
        } as OperationRequest)
        result = mov.success
          ? { success: true }
          : { success: false, error: mov.errors?.[0]?.message || 'Move failed' }
      }
      if (!result.success) {
        // Keep going — collect and continue like every other path.
        failures = recordFailure(opId, failures, entry.name, result.error || 'Move failed')
      }

      if (result.success) {
        processedFiles++
        processedBytes += Math.max(0, entry.size || 0)
      }
      store().updateOperation(opId, {
        processedFiles,
        processedBytes,
        currentFileCopied: result.success ? Math.max(0, entry.size || 0) : 0
      })
    } catch (err) {
      failures = recordFailure(opId, failures, entry.name, String(err))
    }
  }

  await usePanelStore.getState().refresh('left')
  await usePanelStore.getState().refresh('right')

  const finalOp = store().operations.find((o) => o.id === opId)
  if (finalOp && isCancelled(opId)) {
    if (finalOp.status !== 'cancelled') store().updateOperation(opId, { status: 'cancelled' })
    return true
  }
  if (finalOp && finalOp.status !== 'cancelled') {
    if (failures.length > 0) {
      finishWithFailures(opId, processedFiles, 'Moved')
      return true
    }
    store().updateOperation(opId, {
      status: 'done',
      processedFiles,
      processedBytes
    })
    showToast(completionMessage(operationLabels(op), processedFiles, skipped, 'item'), {
      variant: processedFiles > 0 ? 'success' : 'info',
      duration: 3500
    })
    store().removeOperation(opId)
  }
  return true
}

async function executeCopyOrMove(opId: string, op: ReturnType<typeof useOperationsStore.getState>['operations'][number]): Promise<void> {
  const store = () => useOperationsStore.getState()

  try {
    // Same-disk local move → rename (not copy+delete)
    if (await tryLocalFsRenameMove(opId, op)) {
      return
    }

    store().updateOperation(opId, { status: 'enumerating', currentFile: 'Scanning files...' })

    const sourcePaths = op.sourceEntries.map((e) => e.id)
    // Destination directory in the destination plugin's own id grammar
    // (S3 prefix with trailing `/`, absolute sftp path, `C:\` not `C:`).
    const destRoot = canonicalDirLocation(op.destinationPluginId, op.destinationLocationId)
    let fileList: FileItem[]
    try {
      // The source plugin is told this is a move: a move deletes what it
      // enumerates, so it must not descend into directory symlinks.
      fileList = await window.api.util.enumerateFiles(
        op.sourcePluginId,
        sourcePaths,
        destRoot,
        { operation: op.type === 'move' ? 'move' : 'copy', destinationPluginId: op.destinationPluginId }
      )
    } catch (err) {
      store().updateOperation(opId, {
        status: 'error',
        error: `Failed to scan files: ${describeError(String(err))}`
      })
      return
    }

    // Single-file rename-on-copy/move from confirm dialog
    fileList = rebaseDestPaths(fileList, op.destinationPluginId, destRoot)
    fileList = applyDestinationFileName(fileList, op.destinationFileName, op.destinationPluginId)

    if (isCancelled(opId)) {
      // Explicitly mark as cancelled so UI and queue treat it as terminal
      store().updateOperation(opId, { status: 'cancelled' })
      return
    }

    const totalFiles = fileList.filter((f) => !f.isDirectory).length
    const totalBytes = fileList.reduce((sum, f) => sum + f.size, 0)

    store().updateOperation(opId, {
      status: 'running',
      fileList,
      totalFiles,
      totalBytes,
      startTime: Date.now(),
      currentFile: '',
      processedFiles: 0,
      processedBytes: 0,
      failures: []
    })

    // Alt+F9 / whole-archive unpack → local: one extract pass with real progress.
    if (await tryBulkArchiveExtract(opId, op, fileList, totalFiles, totalBytes)) {
      return
    }

    let processedFiles = 0
    let processedBytes = 0
    let failures: OperationFailure[] = []
    // Source files that really left the source (copied AND deleted). A source
    // directory is only removed once every file under it is in this set.
    const movedSources = new Set<string>()
    // Source directories that must survive a move: their destination folder
    // could not be created, or turned out to be the source folder itself.
    const keptDirs = new Set<string>()
    const samePlugin = op.sourcePluginId === op.destinationPluginId
    // Files the user (or a Skip All policy) chose not to transfer.
    let skippedFiles = 0
    let fileNumber = 0

    for (let i = 0; i < fileList.length; i++) {
      if (isCancelled(opId)) break
      const item: WorkItem = fileList[i]

      if (!item.isDirectory) fileNumber++
      store().updateOperation(opId, {
        currentFile: item.relativePath,
        currentFileIndex: i,
        currentFileNumber: fileNumber,
        currentFileSize: item.size,
        currentFileCopied: 0
      })

      const failuresBefore = failures.length
      try {
        if (item.scanError) {
          // Unreadable during the scan. A folder is still created (what could
          // be read inside it follows), but it is never removed by a move.
          failures = recordFailure(opId, failures, item.relativePath, item.scanError)
          if (item.isDirectory) keptDirs.add(item.sourcePath)
        }
        if (item.scanError && !item.isDirectory) {
          // reported above; nothing to transfer
        } else if (item.destError) {
          // Unplaceable name / path (see rebaseDestPaths): fail it, keep the source.
          if (item.isDirectory) keptDirs.add(item.sourcePath)
          failures = recordFailure(opId, failures, item.relativePath, item.destError)
        } else if (item.isSymlink) {
          // A symbolic link. It is copied / relocated AS a link — never
          // followed, so its target is neither duplicated nor emptied.
          const { destDir, destFileName } = splitDestPathForCopy(
            item.destPath,
            item.relativePath,
            op.destinationPluginId
          )
          const verb = op.type === 'move' ? 'moved' : 'copied'
          let linkError: string | null = null
          if (op.sourcePluginId !== 'local-filesystem' || op.destinationPluginId !== 'local-filesystem') {
            linkError = `Symbolic link was not ${verb}: the destination cannot hold links (its target was left untouched)`
          } else if (await window.api.plugins.exists(op.destinationPluginId, item.destPath)) {
            linkError = `Symbolic link was not ${verb}: the destination already exists`
          } else if (op.type !== 'move') {
            const copied = await window.api.plugins.executeOperation(op.sourcePluginId, {
              op: 'copy',
              sourceEntries: [{
                id: item.sourcePath,
                name: destFileName,
                isContainer: false,
                size: 0,
                modifiedAt: 0,
                mimeType: '',
                iconHint: 'file',
                meta: {},
                attributes: { readonly: false, hidden: false, symlink: true }
              }],
              destinationLocationId: destDir,
              destinationPluginId: op.destinationPluginId
            })
            if (copied?.success === false) {
              linkError = `Symbolic link was not copied: ${copied.errors?.[0]?.message || 'copy failed'}`
            }
          } else {
            const moved = await window.api.plugins.executeOperation(op.sourcePluginId, {
              op: 'move',
              sourceEntries: [{
                id: item.sourcePath,
                name: destFileName,
                isContainer: false,
                size: 0,
                modifiedAt: 0,
                mimeType: '',
                iconHint: 'file',
                meta: {},
                attributes: { readonly: false, hidden: false, symlink: true }
              }],
              destinationLocationId: destDir,
              destinationPluginId: op.destinationPluginId
            })
            if (moved?.success === false) {
              linkError = `Symbolic link was not moved: ${moved.errors?.[0]?.message || 'move failed'}`
            }
          }
          if (linkError) {
            failures = recordFailure(opId, failures, item.relativePath, linkError)
          } else {
            movedSources.add(item.sourcePath)
          }
        } else if (item.isDirectory) {
          // Archives create directories implicitly when files are written into
          // them. Decided by the destination PLUGIN: sftp / s3 ids also contain
          // `::` and do need their directories created.
          const destIsArchive = locationStyle(op.destinationPluginId)
            ? op.destinationPluginId === ARCHIVE_PLUGIN_ID
            : isArchivePath(item.destPath)
          if (!destIsArchive) {
            const { destDir: parent, destFileName: name } = splitDestPathForCopy(
              item.destPath,
              '',
              op.destinationPluginId
            )
            if (name) {
              const made = await window.api.plugins.executeOperation(op.destinationPluginId, {
                op: 'createDirectory',
                parentLocationId: parent,
                name
              })
              if (made?.success === false) {
                // No destination folder → nothing may be removed at the source.
                keptDirs.add(item.sourcePath)
                failures = recordFailure(
                  opId,
                  failures,
                  item.relativePath,
                  `Could not create the destination folder: ${made.errors?.[0]?.message || 'createDirectory failed'}`
                )
              } else if (op.type === 'move' && samePlugin) {
                // The "destination" folder may be the source folder itself,
                // reached through an alias (symlinked parent, case-insensitive
                // volume). Its files fail one by one in the copy step; this
                // keeps the (possibly empty) folder from being removed.
                const [src, dst] = await Promise.all([
                  window.api.plugins.statEntry(op.sourcePluginId, item.sourcePath),
                  window.api.plugins.statEntry(op.destinationPluginId, item.destPath)
                ])
                if (src?.fileId && src.fileId === dst?.fileId) {
                  keptDirs.add(item.sourcePath)
                  failures = recordFailure(opId, failures, item.relativePath, SAME_FILE_ERROR)
                }
              }
            }
          }
        } else {
          // Overwrite check (only meaningful for local-filesystem destinations).
          const exists = await window.api.plugins.exists(op.destinationPluginId, item.destPath)
          if (exists) {
            // Honor Settings ▸ Behavior "Confirm before overwrite" (F-10):
            // effectiveOverwritePolicy resolves an undecided ('ask') policy to
            // overwrite-all when the switch is off — same rule on every path.
            const policy: OverwritePolicy = effectiveOverwritePolicy(opId)

            if (policy === 'skip-all') {
              skippedFiles++
              processedBytes += item.size
              store().updateOperation(opId, { processedBytes })
              continue
            }
            if (policy === 'ask') {
              const destInfo = await window.api.plugins.statEntry(op.destinationPluginId || 'local-filesystem', item.destPath)
              const srcEntry = op.sourceEntries.find((e) => e.id === item.sourcePath)
              store().updateOperation(opId, {
                overwritePrompt: {
                  sourcePath: item.sourcePath,
                  sourceName: item.relativePath,
                  sourceSize: item.size,
                  sourceDate: srcEntry?.modifiedAt || 0,
                  destPath: item.destPath,
                  destSize: destInfo?.size || 0,
                  destDate: destInfo?.modifiedAt || 0
                }
              })
              const decision = await waitForOverwriteDecision()
              if (decision === 'cancel' || isCancelled(opId)) break
              if (decision === 'rename') {
                // Write this file under a new name instead of overwriting (F-13).
                const newName = consumeOverwriteRenameValue()
                if (newName) {
                  item.destPath = renameDestTail(item.destPath, newName, op.destinationPluginId)
                  item.relativePath = newName
                  store().updateOperation(opId, { currentFile: newName })
                }
              } else if (decision === 'skip') {
                skippedFiles++
                processedBytes += item.size
                store().updateOperation(opId, { processedBytes })
                continue
              }
            }
          }

          // Stream copy through the plugin system — works across any plugin combination.
          // Progress: main pushes every 50ms + renderer polls getStreamCopyProgress.
          // streamCopyFile invoke returns immediately; completion via STREAM_COPY_DONE.
          const unsubProgress = window.api.util.onCopyFileProgress((bytesCopied) => {
            if (isCancelled(opId)) return
            if (typeof bytesCopied !== 'number' || bytesCopied < 0) return
            setLiveTransferProgress({
              opId,
              bytes: bytesCopied,
              total: item.size,
              fileName: item.relativePath
            })
            store().updateOperation(opId, {
              currentFileCopied: bytesCopied,
              currentFileSize: item.size > 0 ? item.size : undefined
            })
          })

          const { destDir, destFileName } = splitDestPathForCopy(
            item.destPath,
            item.relativePath,
            op.destinationPluginId
          )

          const transferId = newTransferId()
          currentTransferId = transferId
          const stopProgressPoll = startTransferProgressPoll(opId, {
            transferId,
            destPath: item.destPath,
            destPluginId: op.destinationPluginId,
            expectedSize: item.size,
            fileName: item.relativePath,
            intervalMs: 50
          })
          // If user cancelled between loop check and now, abort before starting
          if (isCancelled(opId)) {
            void window.api.util.cancelStreamCopy?.(transferId)
          }
          let result: { success: boolean; bytesWritten: number; error?: string }
          try {
            result = await window.api.util.streamCopyFile(
              op.sourcePluginId,
              item.sourcePath,
              op.destinationPluginId,
              destDir,
              destFileName,
              transferId
            )
            if (result.success && (result.bytesWritten || item.size)) {
              const doneBytes = result.bytesWritten || item.size
              setLiveTransferProgress({
                opId,
                bytes: doneBytes,
                total: item.size || doneBytes,
                fileName: item.relativePath
              })
              store().updateOperation(opId, {
                currentFileCopied: doneBytes,
                currentFileSize: item.size || doneBytes
              })
            }
          } finally {
            if (currentTransferId === transferId) currentTransferId = null
            stopProgressPoll()
            unsubProgress()
          }

          if (isCancelled(opId) || result.error === 'Cancelled') {
            store().updateOperation(opId, { status: 'cancelled' })
            break
          }

          // Ensure the bar shows completion for this file before moving on.
          if (result.success) {
            store().updateOperation(opId, {
              currentFileCopied: result.bytesWritten || item.size
            })
          }

          if (!result.success) {
            // Collect and continue — the summary + per-file list surface at
            // the end (F-07). No more last-error-wins.
            failures = recordFailure(opId, failures, item.relativePath, result.error || 'Copy failed')
          }

          if (op.type === 'move' && result.success) {
            // Source plugin deletes its own entry.
            const removed = await window.api.plugins.executeOperation(op.sourcePluginId, {
              op: 'delete',
              entries: [{
                id: item.sourcePath,
                name: destFileName,
                isContainer: false,
                size: item.size,
                modifiedAt: 0,
                mimeType: '',
                iconHint: 'file',
                meta: {},
                attributes: { readonly: false, hidden: false, symlink: false }
              }]
            })
            if (removed?.success !== false) {
              movedSources.add(item.sourcePath)
            } else {
              // The copy landed but the original is still there — say so,
              // rather than reporting a clean move.
              failures = recordFailure(
                opId,
                failures,
                item.relativePath,
                `Copied, but the original could not be removed: ${removed.errors?.[0]?.message || 'delete failed'}`
              )
            }
          }
        }
      } catch (err) {
        if (isCancelled(opId)) break
        // Resilient: collect the failure but keep going for other files.
        failures = recordFailure(opId, failures, item.relativePath, String(err))
      }

      if (isCancelled(opId)) break

      const succeeded = failures.length === failuresBefore
      if (!item.isDirectory && succeeded) {
        processedFiles++
        processedBytes += item.size
      }
      // Clear in-flight bytes so total bar doesn't double-count completed files.
      store().updateOperation(opId, {
        processedFiles,
        processedBytes,
        currentFileCopied: 0
      })
    }

    // For move, delete source directories — but only those whose every file
    // was moved. A skipped, failed or never-reached file keeps its folder
    // (and all ancestors) in place; `onlyIfEmpty` makes plugins that support
    // it refuse to remove a folder that still holds anything.
    if (op.type === 'move' && !isCancelled(opId)) {
      const dirs = movableSourceDirs(fileList, movedSources, keptDirs)
      for (const dir of dirs) {
        if (isCancelled(opId)) break
        try {
          const removed = await window.api.plugins.executeOperation(op.sourcePluginId, {
            op: 'delete',
            onlyIfEmpty: true,
            entries: [{
              id: dir.sourcePath,
              name: dir.relativePath,
              isContainer: true,
              size: 0,
              modifiedAt: 0,
              mimeType: '',
              iconHint: 'folder',
              meta: {},
              attributes: { readonly: false, hidden: false, symlink: false }
            }]
          })
          if (removed?.success === false) {
            // Content is at the destination; the leftover folder is reported
            // rather than passed off as a clean move.
            failures = recordFailure(
              opId,
              failures,
              dir.relativePath,
              `Moved, but the source folder could not be removed: ${removed.errors?.[0]?.message || 'delete failed'}`
            )
          }
        } catch (err) {
          failures = recordFailure(
            opId,
            failures,
            dir.relativePath,
            `Moved, but the source folder could not be removed: ${String(err)}`
          )
        }
      }
    }

    await usePanelStore.getState().refresh('left')
    await usePanelStore.getState().refresh('right')

    const finalOp = store().operations.find((o) => o.id === opId)
    // If we broke out due to cancel, ensure terminal cancelled status (not left as running)
    if (finalOp && isCancelled(opId) && finalOp.status !== 'cancelled') {
      store().updateOperation(opId, { status: 'cancelled' })
    }
    const afterCancel = store().operations.find((o) => o.id === opId)
    if (afterCancel && afterCancel.status !== 'error' && afterCancel.status !== 'cancelled') {
      const labels = operationLabels(op)
      // Failures collected along the way get their summary + per-file list now.
      if (failures.length > 0) {
        finishWithFailures(opId, afterCancel.processedFiles, labels.done)
        return
      }
      store().updateOperation(opId, { status: 'done' })
      // Only what was really transferred counts (never the enumerated total:
      // "Skip All" used to report every skipped file as copied).
      const count = processedFiles
      showToast(completionMessage(labels, count, skippedFiles), {
        variant: count > 0 || skippedFiles === 0 ? 'success' : 'info',
        duration: 3500
      })
      // Copied / packed without a miss: unmark the sources, like TC does.
      if (op.type === 'copy' && skippedFiles === 0) clearSourceSelection(op)
    }
    // Success: auto-dismiss. Errors and cancels are left for user to review/dismiss.
    const terminal = store().operations.find((o) => o.id === opId)
    if (terminal && (terminal.status === 'done' || terminal.status === 'running')) {
      store().removeOperation(opId)
    }
  } catch (err) {
    // Top-level safety net — never leave operation stuck in enumerating or running
    const current = store().operations.find((o) => o.id === opId)
    if (current && current.status !== 'error' && current.status !== 'cancelled') {
      store().updateOperation(opId, {
        status: 'error',
        error: `Operation failed: ${describeError(String(err))}`
      })
    }
  } finally {
    currentTransferId = null
  }
}

export async function executeOperation(opId: string): Promise<void> {
  const op = useOperationsStore.getState().operations.find((o) => o.id === opId)
  if (!op) return

  try {
    if (op.type === 'delete') {
      await executeDelete(opId, op)
    } else {
      await executeCopyOrMove(opId, op)
    }
  } catch (err) {
    // Ultimate safety net — ensure we never leave an op blocking the queue
    const store = useOperationsStore.getState()
    const current = store.operations.find((o) => o.id === opId)
    if (current && current.status !== 'error' && current.status !== 'cancelled' && current.status !== 'done') {
      store.updateOperation(opId, {
        status: 'error',
        error: `Operation failed: ${describeError(String(err))}`
      })
    }
  }
}

/**
 * Subscribe the executor to the operations store: whenever a queued op appears
 * and nothing is currently running/enumerating, start it. Returns an unsubscribe.
 */
export function startOperationQueue(): () => void {
  let running = false
  /** Track previous statuses so we only fire cancel side-effects once. */
  const knownStatus = new Map<string, FileOperation['status']>()

  const tryStart = (): void => {
    if (running) return
    const store = useOperationsStore.getState()
    // Only live work blocks the queue — cancelled/error/done must not
    if (store.operations.some((o) => o.status === 'running' || o.status === 'enumerating')) return
    const next = store.operations.find((o) => o.status === 'queued')
    if (!next) return
    running = true
    executeOperation(next.id).finally(() => {
      running = false
      // After finishing, another queued op may have appeared — check again.
      tryStart()
    })
  }

  const onStoreChange = (): void => {
    const ops = useOperationsStore.getState().operations
    for (const op of ops) {
      const prev = knownStatus.get(op.id)
      if (op.status === 'cancelled' && prev !== 'cancelled') {
        // Abort IPC stream + unblock overwrite wait so executeOperation can exit
        notifyOperationCancelled(op.id)
      }
      knownStatus.set(op.id, op.status)
    }
    // Drop ids that were removed
    for (const id of knownStatus.keys()) {
      if (!ops.some((o) => o.id === id)) knownStatus.delete(id)
    }
    tryStart()
  }

  const unsubscribe = useOperationsStore.subscribe(onStoreChange)
  // Run once in case ops are already queued when we subscribe.
  tryStart()
  return unsubscribe
}
