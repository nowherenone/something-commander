import React, { useState } from 'react'
import { Modal } from '../primitives/Modal'
import styles from '../../styles/dialogs.module.css'

interface MkdirDialogProps {
  onClose: () => void
  onSubmit: (name: string) => void | Promise<void>
  /** Defaults make this the F7 "Create Directory" prompt; Shift+F4 reuses it for a new file. */
  title?: string
  placeholder?: string
}

export function MkdirDialog({
  onClose,
  onSubmit,
  title = 'Create Directory',
  placeholder = 'Directory name'
}: MkdirDialogProps): React.JSX.Element {
  const [name, setName] = useState('')

  const submit = (): void => {
    const trimmed = name.trim()
    if (!trimmed) return
    onSubmit(trimmed)
  }

  return (
    <Modal
      id="mkdir"
      onClose={onClose}
      title={title}
      width={360}
      bodyStyle={{ padding: 20 }}
      footer={
        <>
          <button
            className={`${styles.btn} ${styles.btnSecondary}`}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={submit}
            disabled={!name.trim()}
          >
            Create
          </button>
        </>
      }
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') {
            // The dialog unmounts on these keys; without this the window
            // handler then sees them too and opens the row under the cursor.
            e.preventDefault()
            e.stopPropagation()
          }
          if (e.key === 'Enter') submit()
          if (e.key === 'Escape') onClose()
        }}
        placeholder={placeholder}
        className={styles.settingsInput}
        style={{ width: '100%', boxSizing: 'border-box' }}
      />
    </Modal>
  )
}
