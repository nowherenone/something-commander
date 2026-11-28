import React, { useState, useEffect, useRef } from 'react'
import type { Entry } from '@shared/types'
import { formatSize } from '../../utils/format'
import { useSizeFormat } from '../../stores/settings-store'
import { Modal } from '../primitives/Modal'
import { EntryIcon } from '../icons'
import styles from '../../styles/dialogs.module.css'
import { TailPath } from '../primitives/TailPath'

interface ArchiveFormat {
  label: string
  extensions: string[]
  primaryExtension: string
  supportsWrite: boolean
}

interface ConfirmOperationProps {
  type: 'copy' | 'move' | 'delete' | 'pack' | 'unpack'
  entries: Entry[]
  sourceDir: string
  destDir: string
  /** Delete only: items go to the OS trash rather than being erased. */
  toTrash?: boolean
  /** Dialog title when it is not just the operation name ("Copy in place"). */
  title?: string
  onConfirm: (destDir: string) => void | Promise<void>
  onCancel: () => void
}

export function ConfirmOperation({
  type,
  entries,
  sourceDir,
  destDir,
  toTrash,
  title,
  onConfirm,
  onCancel
}: ConfirmOperationProps): React.JSX.Element {
  const sizeFormat = useSizeFormat()
  const [editDest, setEditDest] = useState(destDir)
  const [writableFormats, setWritableFormats] = useState<ArchiveFormat[]>([])
  const [selectedFormat, setSelectedFormat] = useState<string>('')
  const destInputRef = useRef<HTMLInputElement>(null)

  const totalSize = entries.reduce((sum, e) => sum + (e.size > 0 ? e.size : 0), 0)
  const fileCount = entries.filter((e) => !e.isContainer).length
  const dirCount = entries.filter((e) => e.isContainer).length
  const isSingleFileRename =
    (type === 'copy' || type === 'move') && entries.length === 1 && !entries[0].isContainer

  useEffect(() => {
    if (type !== 'pack') return
    window.api.util.getArchiveFormats().then((formats) => {
      const writable = formats.filter((f) => f.supportsWrite)
      setWritableFormats(writable)
      const current = writable.find((f) =>
        f.extensions.some((ext) => editDest.toLowerCase().endsWith(ext))
      )
      setSelectedFormat(current?.primaryExtension ?? writable[0]?.primaryExtension ?? '.zip')
    })
  }, [type]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleFormatChange = (primaryExt: string): void => {
    setSelectedFormat(primaryExt)
    const allExts = writableFormats.flatMap((f) => f.extensions)
    const matchedExt = allExts.find((ext) => editDest.toLowerCase().endsWith(ext))
    if (matchedExt) {
      setEditDest(editDest.slice(0, editDest.length - matchedExt.length) + primaryExt)
    } else {
      setEditDest(editDest + primaryExt)
    }
  }

  const typeLabel =
    type === 'copy'
      ? 'Copy'
      : type === 'move'
        ? 'Move'
        : type === 'delete'
          ? 'Delete'
          : type === 'pack'
            ? 'Pack'
            : 'Unpack'
  const destLabel =
    type === 'pack'
      ? 'Archive:'
      : type === 'unpack'
        ? 'Extract to:'
        : isSingleFileRename
          ? 'To (path or file name):'
          : 'To:'

  // The part a user most often retypes is preselected: the file name (without
  // extension) for a single file, the archive name when packing.
  const preselectName = isSingleFileRename || type === 'pack'
  useEffect(() => {
    if (!preselectName) return
    const el = destInputRef.current
    if (!el) return
    const v = el.value
    const slash = Math.max(v.lastIndexOf('/'), v.lastIndexOf('\\'))
    const start = slash >= 0 ? slash + 1 : 0
    const dot = v.lastIndexOf('.')
    const end = dot > start ? dot : v.length
    const select = (): void => {
      el.focus()
      el.setSelectionRange(start, end)
    }
    select()
    requestAnimationFrame(select)
  }, [preselectName])

  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && document.activeElement instanceof HTMLButtonElement) {
        // Enter presses the focused button — Tab to Cancel, Enter must cancel.
        e.stopPropagation()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        onConfirm(editDest)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCancel()
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        document.activeElement instanceof HTMLButtonElement &&
        document.activeElement.dataset.confirmButton !== undefined
      ) {
        // Left / Right move between Cancel and the default button.
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>('button[data-confirm-button]')
        )
        const i = buttons.indexOf(document.activeElement)
        const next = buttons[(i + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length]
        e.preventDefault()
        e.stopPropagation()
        next?.focus()
      } else if (e.key === 'Tab') {
        // Modal's focus trap handles Tab — it must reach it.
      } else if (!(document.activeElement instanceof HTMLInputElement)) {
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [editDest, onConfirm, onCancel])

  // Rendered through the shared Modal: role=dialog + aria-modal, a focus trap
  // (Tab used to walk out into the menu bar), focus handed back on close, and
  // an overlay-store entry so the panels ignore the keyboard meanwhile.
  return (
    <Modal
      id="confirm-op"
      onClose={onCancel}
      title={title ?? typeLabel}
      width={460}
      footer={
        <>
          <button
            className={`${styles.btn} ${styles.btnSecondary}`}
            data-confirm-button="cancel"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className={`${styles.btn} ${type === 'delete' ? styles.btnDanger : styles.btnPrimary}`}
            data-confirm-button="confirm"
            onClick={() => onConfirm(editDest)}
            autoFocus={type === 'delete'}
          >
            {typeLabel} (Enter)
          </button>
        </>
      }
    >
          <div className={styles.confirmSection}>
            <div className={styles.confirmMeta}>
              {type === 'pack' ? 'Pack' : type === 'unpack' ? 'Unpack' : typeLabel}{' '}
              {entries.length} item{entries.length !== 1 ? 's' : ''}
              {fileCount > 0 && ` (${fileCount} file${fileCount !== 1 ? 's' : ''}`}
              {dirCount > 0 && `${fileCount > 0 ? ', ' : ' ('}${dirCount} folder${dirCount !== 1 ? 's' : ''}`}
              {(fileCount > 0 || dirCount > 0) && ')'}
              {totalSize > 0 && ` — ${formatSize(totalSize, sizeFormat)}`}
            </div>
            <div className={styles.confirmList}>
              {entries.slice(0, 20).map((e) => (
                <div key={e.id}>
                  {e.isContainer ? <EntryIcon hint="folder" /> : <EntryIcon hint="file" />}{' '}
                  {e.name}
                </div>
              ))}
              {entries.length > 20 && (
                <div>...and {entries.length - 20} more</div>
              )}
            </div>
          </div>

          {type !== 'delete' && (
            <div className={styles.confirmSection}>
              <div className={styles.confirmFieldLabel}>From</div>
              <TailPath className={styles.confirmPath} path={sourceDir} testId="confirm-from" />
            </div>
          )}

          {type === 'pack' && writableFormats.length > 1 && (
            <div className={styles.confirmSection}>
              <div className={styles.confirmFieldLabel}>Format</div>
              <div className={styles.chipRow}>
                {writableFormats.map((fmt) => (
                  <button
                    key={fmt.primaryExtension}
                    type="button"
                    className={`${styles.chip}${selectedFormat === fmt.primaryExtension ? ` ${styles.chipActive}` : ''}`}
                    onClick={() => handleFormatChange(fmt.primaryExtension)}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {type !== 'delete' && (
            <div className={styles.confirmSection}>
              <div className={styles.confirmFieldLabel}>{destLabel}</div>
              <input
                ref={destInputRef}
                autoFocus
                spellCheck={false}
                className={styles.confirmInput}
                value={editDest}
                onChange={(e) => setEditDest(e.target.value)}
              />
              {isSingleFileRename && (
                <p className={styles.settingsHint} style={{ marginTop: 'var(--space-2)' }}>
                  Edit the name to copy/move under a new name. A bare name goes to the target
                  folder, a folder path keeps the file&apos;s own name, a relative path starts at the
                  source folder.
                </p>
              )}
            </div>
          )}

          {type === 'delete' &&
            (toTrash ? (
              <p className={styles.settingsHint}>
                Items go to the trash. Shift+Delete erases them permanently.
              </p>
            ) : (
              <div className={styles.confirmDanger}>
                Permanent delete. This action cannot be undone.
              </div>
            ))}
    </Modal>
  )
}
