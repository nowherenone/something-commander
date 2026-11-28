import type { Entry } from './entry'

export type PluginOperation = 'copy' | 'move' | 'delete' | 'rename' | 'createDirectory'

export type OperationRequest =
  | {
      op: 'copy'
      sourceEntries: Entry[]
      destinationLocationId: string
      destinationPluginId: string
      /** Name to give the moved entry at the destination (one step, no detour). */
      destinationName?: string
      /** Replace an existing destination file; only after the user chose Overwrite. */
      overwrite?: boolean
    }
  | {
      op: 'move'
      sourceEntries: Entry[]
      destinationLocationId: string
      destinationPluginId: string
    }
  | {
      op: 'delete'
      entries: Entry[]
      /** Remove directories only when empty (never recursive). Used after a move. */
      onlyIfEmpty?: boolean
      /** Send to the OS trash instead of deleting permanently, where supported. */
      toTrash?: boolean
    }
  | { op: 'rename'; entry: Entry; newName: string; overwrite?: boolean }
  | { op: 'createDirectory'; parentLocationId: string; name: string }

export interface OperationResult {
  success: boolean
  errors?: Array<{ entryId: string; message: string }>
}
