import { ipcMain } from 'electron'
import * as fs from 'fs/promises'
import * as path from 'path'
import { IPC_CHANNELS } from '@shared/types/ipc-channels'
import { cancelSearch, runSearch } from './file-search'

async function calcFolderSize(dirPath: string): Promise<number> {
  let total = 0
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        total += await calcFolderSize(fullPath)
      } else {
        try {
          const stat = await fs.stat(fullPath)
          total += stat.size
        } catch { /* skip files we can't stat */ }
      }
    }
  } catch { /* skip dirs we can't read */ }
  return total
}

/** Local-filesystem search + folder-size handlers. */
export function registerSearchIPC(): void {
  ipcMain.handle(IPC_CHANNELS.CALC_FOLDER_SIZE, (_event, folderPath: string) =>
    calcFolderSize(folderPath)
  )

  ipcMain.handle(
    IPC_CHANNELS.SEARCH_FILES,
    (
      _event,
      rootPath: string,
      pattern: string,
      contentPattern: string,
      maxResults: number = 500,
      searchId?: string
    ) => runSearch(searchId, rootPath, pattern, contentPattern, maxResults)
  )

  // Esc in the search dialog: stop walking the disk, keep what was found.
  ipcMain.handle(IPC_CHANNELS.CANCEL_SEARCH, (_event, searchId: string) => cancelSearch(searchId))
}
