import { useCallback, useEffect, useRef, useState } from 'react'
import { useDragStore } from '../stores/drag-store'
import { useAppStore } from '../stores/app-store'
import { usePanelStore, parentOffset } from '../stores/panel-store'
import { useOperationsStore } from '../stores/operations-store'
import { useSettingsStore } from '../stores/settings-store'
import {
  classifyDestInput,
  defaultCopyMoveDestPath,
  getBaseName,
  normalizeLocationPath,
  resolveDestInput,
  splitPathTail,
  wouldCopyIntoSelf
} from '../utils/entry-helpers'
import { supportsTrash } from '../utils/trash'
import { joinLocation } from '@shared/location-id'
import { startOperationQueue, resolveOverwriteAction } from '../services/file-operation-service'
import { showToast } from '../components/layout/Toast'
import { resolvePackTarget, toArchiveRootEntries } from '../utils/archive-ops'
import type { Entry } from '@shared/types'

const normalizeId = (id: string): string => (id.length > 1 ? id.replace(/[\\/]+$/, '') : id)

export interface PendingOperation {
  type: 'copy' | 'move' | 'delete' | 'pack' | 'unpack'
  entries: Entry[]
  sourceDir: string
  sourcePluginId: string
  destDir: string
  destPluginId: string
  /** Delete only: skip the trash (Shift+Delete). */
  permanent?: boolean
  /** Dialog title when it is not simply the operation name ("Copy in place"). */
  title?: string
  /** Location id of the folder the entries come from (base for relative input). */
  sourceLocationId?: string
  /** Location id of the target panel's folder (base for a bare file name). */
  targetLocationId?: string
}

/** Shown when an operation is asked for on the "Filesystems" home page. */
const HOME_PAGE_HINT = 'Open a folder first'

/** Why a folder cannot go to the typed target: it is the folder itself or inside it. */
export function intoSelfMessage(type: 'copy' | 'move'): string {
  return type === 'move' ? 'Cannot move a folder into itself' : 'Cannot copy a folder into itself'
}

/** "report.txt" → "report copy.txt" (Shift+F5 / F5 into the same folder). */
function copyInPlaceName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} copy${name.slice(dot)}` : `${name} copy`
}

async function statOrNull(
  pluginId: string,
  id: string
): Promise<{ isDirectory?: boolean } | null> {
  try {
    return (await window.api.plugins.statEntry(pluginId, id)) ?? null
  } catch {
    return null
  }
}

async function homeDirOrUndefined(): Promise<string | undefined> {
  try {
    const home = await window.api.util.getHomeDir?.()
    return typeof home === 'string' && home ? home : undefined
  } catch {
    return undefined
  }
}

// Re-exported so the overwrite prompt UI (OperationDialog) keeps its import.
export { resolveOverwriteAction }

/**
 * Orchestrates the pending confirmation dialog (copy/move/delete/pack/unpack)
 * and starts the background operation queue once per renderer session. The
 * heavy lifting lives in `services/file-operation-service`.
 */
export function useFileOperations() {
  // Kick off the operation queue subscription on mount. It runs for the
  // lifetime of the renderer regardless of how many components call this hook.
  useEffect(() => startOperationQueue(), [])

  const getSelectedEntries = useCallback(() => {
    const activePanel = useAppStore.getState().activePanel
    const tab = usePanelStore.getState().getActiveTab(activePanel)
    // The "Filesystems" home page (no location) lists drives and bookmarks:
    // they can be opened, never copied, moved, packed or deleted.
    const onHomePage = tab.locationId === null || tab.locationId === undefined
    if (onHomePage) return { selected: [] as Entry[], tab, activePanel, onHomePage }
    let selected = tab.entries.filter((e) => tab.selectedEntryIds.has(e.id))
    if (selected.length === 0) {
      const offset = parentOffset(tab)
      const idx = tab.cursorIndex - offset
      if (idx >= 0 && idx < tab.entries.length) {
        selected = [tab.entries[idx]]
      }
    }
    return { selected, tab, activePanel, onHomePage }
  }, [])

  const [pendingOp, setPendingOp] = useState<PendingOperation | null>(null)
  const confirmBusy = useRef(false)

  // Drag-and-drop goes through the same confirmation as F5 / F6: the user
  // sees what is copied or moved where, and can edit the target, before
  // anything happens (a stray drop must never move a folder silently).
  useEffect(() => {
    const drag = useDragStore.getState()
    drag.setDropHandler((req) => {
      if (req.sourceEntries.length === 0) return true
      setPendingOp({
        type: req.type,
        entries: req.sourceEntries,
        sourceDir: req.sourceEntries[0].id.replace(/[\\/][^\\/]*$/, '') || req.destinationDisplay,
        sourcePluginId: req.sourcePluginId,
        destDir: defaultCopyMoveDestPath(req.destinationLocationId, req.sourceEntries),
        destPluginId: req.destinationPluginId,
        targetLocationId: req.destinationLocationId
      })
      return true
    })
    return () => useDragStore.getState().setDropHandler(null)
  }, [])

  const queueTwoPanelOp = useCallback(
    (type: 'copy' | 'move') => {
      const { selected, tab, activePanel, onHomePage } = getSelectedEntries()
      if (onHomePage) {
        showToast(HOME_PAGE_HINT)
        return
      }
      if (selected.length === 0) {
        showToast('Nothing selected')
        return
      }
      const otherPanel = activePanel === 'left' ? 'right' : 'left'
      const destTab = usePanelStore.getState().getActiveTab(otherPanel)
      if (!destTab.locationId) {
        showToast('Select a destination folder')
        return
      }

      // Both panels show the same folder. For one file the only thing that
      // can differ is the name, so the dialog opens on an editable name
      // (F5 = copy in place under "name copy.ext", F6 = rename) instead of
      // failing with "source and destination are the same".
      const sameFolder =
        tab.pluginId === destTab.pluginId &&
        !!tab.locationId &&
        normalizeLocationPath(tab.locationId) === normalizeLocationPath(destTab.locationId)
      if (sameFolder && selected.length === 1 && !selected[0].isContainer) {
        const name = type === 'copy' ? copyInPlaceName(selected[0].name) : selected[0].name
        setPendingOp({
          type,
          entries: selected,
          sourceDir: tab.locationDisplay,
          sourcePluginId: tab.pluginId,
          destDir: joinLocation(tab.pluginId, tab.locationId!, name),
          destPluginId: tab.pluginId,
          title: type === 'copy' ? 'Copy in place' : 'Move / rename',
          sourceLocationId: tab.locationId!,
          targetLocationId: tab.locationId!
        })
        return
      }

      // No preflight on the default target: when the other panel is INSIDE a
      // selected folder the dialog still opens with that target filled in, so
      // the user can type another one. A folder into itself is refused only on
      // confirm (confirmOperation), with the dialog left open.

      // Single file → confirm field is full path (dir + name) so rename-on-copy works.
      const destDir = defaultCopyMoveDestPath(destTab.locationId, selected)

      setPendingOp({
        type,
        entries: selected,
        sourceDir: tab.locationDisplay,
        sourcePluginId: tab.pluginId,
        destDir,
        destPluginId: destTab.pluginId,
        sourceLocationId: tab.locationId ?? undefined,
        targetLocationId: destTab.locationId
      })
    },
    [getSelectedEntries]
  )

  const handleCopy = useCallback(() => queueTwoPanelOp('copy'), [queueTwoPanelOp])

  /** Shift+F5 — duplicate the file under the cursor in its own folder, under a new name. */
  const handleCopyInPlace = useCallback(() => {
    const { selected, tab, onHomePage } = getSelectedEntries()
    if (onHomePage) {
      showToast(HOME_PAGE_HINT)
      return
    }
    if (selected.length !== 1 || selected[0].isContainer || !tab.locationId) {
      showToast('Copy in place works on a single file')
      return
    }
    setPendingOp({
      type: 'copy',
      entries: selected,
      sourceDir: tab.locationDisplay,
      sourcePluginId: tab.pluginId,
      destDir: joinLocation(tab.pluginId, tab.locationId, copyInPlaceName(selected[0].name)),
      destPluginId: tab.pluginId,
      title: 'Copy in place',
      sourceLocationId: tab.locationId,
      targetLocationId: tab.locationId
    })
  }, [getSelectedEntries])
  const handleMove = useCallback(() => queueTwoPanelOp('move'), [queueTwoPanelOp])

  const requestDelete = useCallback(
    (permanent: boolean) => {
      const { selected, tab, onHomePage } = getSelectedEntries()
      if (onHomePage) {
        showToast(HOME_PAGE_HINT)
        return
      }
      if (selected.length === 0) {
        showToast('Nothing selected')
        return
      }

      // "Confirm before delete" off → enqueue straight away (setting honored),
      // but only when the items really go to a trash they can come back from.
      // A permanent delete always asks — Shift+Delete, and plain F8 on a
      // plugin that has no trash (archive, sftp, s3…).
      const recoverable = !permanent && supportsTrash(tab.pluginId)
      if (!useSettingsStore.getState().confirmDelete && recoverable) {
        useOperationsStore.getState().enqueue({
          type: 'delete',
          sourceEntries: selected,
          sourcePluginId: tab.pluginId,
          destinationDisplay: '',
          destinationLocationId: '',
          destinationPluginId: tab.pluginId
        })
        return
      }

      setPendingOp({
        type: 'delete',
        entries: selected,
        sourceDir: tab.locationDisplay,
        sourcePluginId: tab.pluginId,
        destDir: '',
        destPluginId: tab.pluginId,
        permanent
      })
    },
    [getSelectedEntries]
  )

  /** F8 / Delete: to the trash where the plugin has one. */
  const handleDelete = useCallback(() => requestDelete(false), [requestDelete])
  /** Shift+Delete / Shift+F8: erase, never the trash. */
  const handleDeletePermanent = useCallback(() => requestDelete(true), [requestDelete])

  /**
   * Confirm the pending dialog. Returns (or resolves to) nothing; when the
   * input is not usable a toast says why and the dialog STAYS OPEN, so the
   * typed path is not lost.
   */
  const confirmOperation = useCallback((destInput: string): void | Promise<void> => {
    if (!pendingOp || confirmBusy.current) return
    const op = pendingOp
    const close = (): void => setPendingOp(null)

    if (op.type === 'delete') {
      // Delete has no destination; confirm dialog passes empty destInput.
      close()
      useOperationsStore.getState().enqueue({
        type: 'delete',
        sourceEntries: op.entries,
        sourcePluginId: op.sourcePluginId,
        destinationDisplay: '',
        destinationLocationId: '',
        destinationPluginId: op.sourcePluginId,
        permanent: op.permanent
      })
      return
    }

    const isSingleFile =
      (op.type === 'copy' || op.type === 'move') &&
      op.entries.length === 1 &&
      !op.entries[0].isContainer

    /** Typed text → full path + owning plugin (relative / bare / ~ resolved). */
    const resolve = (homeDir?: string): ReturnType<typeof resolveDestInput> =>
      resolveDestInput(destInput, {
        sourceDir: op.sourceLocationId ?? '',
        sourcePluginId: op.sourcePluginId,
        targetDir: op.targetLocationId ?? '',
        targetPluginId: op.destPluginId,
        homeDir,
        // An archive name behaves like a file name: bare = in the target panel.
        isSingleFile: isSingleFile || op.type === 'pack'
      })

    const finish = (resolved: ReturnType<typeof resolveDestInput>, destIsDirectory: boolean): void => {
      if (!resolved.ok) {
        showToast(resolved.error)
        return
      }

      if (op.type === 'pack') {
        // resolved.path is the full archive path (e.g. D:\dest\archive.zip)
        const target = resolvePackTarget(resolved.path, resolved.pluginId)
        if (!target.ok) {
          showToast(target.error, { variant: 'error', duration: 6000 })
          return
        }
        close()
        useOperationsStore.getState().enqueue({
          type: 'copy',
          kind: 'pack',
          sourceEntries: op.entries,
          sourcePluginId: op.sourcePluginId,
          destinationDisplay: resolved.path,
          destinationLocationId: target.destinationLocationId,
          destinationPluginId: 'archive'
        })
        return
      }

      if (op.type === 'unpack') {
        // Transform archive file entries to archive-root entries (archiveRef::).
        // The ref carries the source plugin so archives on sftp / smb / s3 (or
        // inside another archive) are read through that plugin.
        const archiveRootEntries = toArchiveRootEntries(op.entries, op.sourcePluginId)
        close()
        useOperationsStore.getState().enqueue({
          type: 'copy',
          kind: 'unpack',
          sourceEntries: archiveRootEntries,
          sourcePluginId: 'archive',
          destinationDisplay: resolved.path,
          destinationLocationId: resolved.path,
          destinationPluginId: resolved.pluginId
        })
        return
      }

      // copy / move — a single file may carry a new name in the last segment,
      // unless the path ends with a separator or names an existing folder
      // ("into that folder", keeping the file's own name).
      let destDir = resolved.path
      let destFileName: string | undefined
      if (isSingleFile) {
        if (resolved.endsWithSeparator || destIsDirectory) {
          destFileName = op.entries[0].name
        } else {
          const { parent, name } = splitPathTail(resolved.path)
          // "/a.txt" → the root folder, not an empty one.
          destDir = parent || (/^[/\\]/.test(resolved.path) ? resolved.path.slice(0, 1) : '')
          destFileName = name || op.entries[0].name
        }
      }
      if (!destDir) {
        showToast('Destination path is empty')
        return
      }
      if (wouldCopyIntoSelf(op.entries, destDir)) {
        showToast(intoSelfMessage(op.type === 'move' ? 'move' : 'copy'))
        return
      }
      // Copying or moving something onto itself would at best do nothing and
      // at worst truncate the file it is reading from.
      if (op.sourcePluginId === resolved.pluginId) {
        const ontoItself = op.entries.some((e) => {
          const target = joinLocation(
            resolved.pluginId,
            destDir,
            (isSingleFile && destFileName) || e.name
          )
          return normalizeId(target) === normalizeId(e.id)
        })
        if (ontoItself) {
          showToast(
            isSingleFile
              ? 'Source and destination are the same — type a different name or folder'
              : 'Source and destination are the same — choose another folder'
          )
          return
        }
      }
      const display =
        isSingleFile && destFileName
          ? `${destDir.replace(/[/\\]+$/, '')}${destDir.includes('\\') ? '\\' : '/'}${destFileName}`
          : destDir
      close()
      useOperationsStore.getState().enqueue({
        type: op.type,
        sourceEntries: op.entries,
        sourcePluginId: op.sourcePluginId,
        destinationDisplay: display,
        destinationLocationId: destDir,
        destinationPluginId: resolved.pluginId,
        destinationFileName: isSingleFile ? destFileName : undefined
      })
    }

    // Stay synchronous whenever nothing has to be looked up (pack, unpack,
    // several items, a path that ends with a separator); only `~` and the
    // "is this an existing folder?" check for a single file need a round trip.
    const needsHome = classifyDestInput(destInput) === 'home'
    const first = needsHome ? null : resolve()
    const needsStat = isSingleFile && (!first || (first.ok && !first.endsWithSeparator))
    if (!needsHome && !needsStat) {
      finish(first!, false)
      return
    }
    // A second Enter while the lookup is in flight must not enqueue twice.
    confirmBusy.current = true
    return (async () => {
      try {
        const resolved = first ?? resolve(await homeDirOrUndefined())
        let destIsDirectory = false
        if (isSingleFile && resolved.ok && !resolved.endsWithSeparator) {
          const info = await statOrNull(resolved.pluginId, resolved.path)
          destIsDirectory = !!info?.isDirectory
        }
        finish(resolved, destIsDirectory)
      } finally {
        confirmBusy.current = false
      }
    })()
  }, [pendingOp])

  const cancelOperation = useCallback(() => setPendingOp(null), [])

  const handlePack = useCallback(() => {
    const { selected, tab, activePanel, onHomePage } = getSelectedEntries()
    if (onHomePage) {
      showToast(HOME_PAGE_HINT)
      return
    }
    if (selected.length === 0) {
      showToast('Nothing selected')
      return
    }
    const otherPanel = activePanel === 'left' ? 'right' : 'left'
    const destTab = usePanelStore.getState().getActiveTab(otherPanel)
    if (!destTab.locationId) {
      showToast('Select a destination folder')
      return
    }

    // Several files are named after the folder they come from, like most
    // archivers do; 'archive' only when that folder has no usable name.
    const folderName =
      (tab.locationId ?? '')
        .split(/::|[/\\]/)
        .filter((seg) => seg && !seg.endsWith(':')) // not "C:"
        .pop()
        ?.replace(/\.(zip|tar|tgz|tar\.gz|7z)$/i, '') || 'archive'
    const baseName = selected.length === 1 ? getBaseName(selected[0].name) : folderName
    const loc = destTab.locationId.replace(/[/\\]$/, '')
    const sep = loc.includes('/') && !loc.includes('\\') ? '/' : '\\'
    const defaultArchivePath = loc + sep + baseName + '.zip'

    setPendingOp({
      type: 'pack',
      entries: selected,
      sourceDir: tab.locationDisplay,
      sourcePluginId: tab.pluginId,
      destDir: defaultArchivePath,
      destPluginId: destTab.pluginId,
      sourceLocationId: tab.locationId ?? undefined,
      targetLocationId: destTab.locationId
    })
  }, [getSelectedEntries])

  const handleUnpack = useCallback(async () => {
    const { selected, tab, activePanel, onHomePage } = getSelectedEntries()
    if (onHomePage) {
      showToast(HOME_PAGE_HINT)
      return
    }
    const candidates = selected.filter((e) => !e.isContainer)
    if (candidates.length === 0) {
      showToast('Nothing selected')
      return
    }
    const checks = await Promise.all(
      candidates.map((e) => window.api.util.isArchive(e.id).then((is) => ({ e, is })))
    )
    const archives = checks.filter((x) => x.is).map((x) => x.e)
    if (archives.length === 0) {
      showToast('No archives selected')
      return
    }
    const otherPanel = activePanel === 'left' ? 'right' : 'left'
    const destTab = usePanelStore.getState().getActiveTab(otherPanel)
    if (!destTab.locationId) {
      showToast('Select a destination folder')
      return
    }

    setPendingOp({
      type: 'unpack',
      entries: archives,
      sourceDir: tab.locationDisplay,
      sourcePluginId: tab.pluginId,
      destDir: destTab.locationId,
      destPluginId: destTab.pluginId,
      sourceLocationId: tab.locationId ?? undefined,
      targetLocationId: destTab.locationId
    })
  }, [getSelectedEntries])

  return {
    handleCopy,
    handleCopyInPlace,
    handleMove,
    handleDelete,
    handleDeletePermanent,
    handlePack,
    handleUnpack,
    pendingOp,
    confirmOperation,
    cancelOperation,
    getSelectedEntries
  }
}
