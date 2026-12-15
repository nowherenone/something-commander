import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { IPC_CHANNELS } from '../shared/types/ipc-channels'
import type { CmdRunEvent, CmdStartOptions, CmdPathCompletion } from '../shared/types/cmdline'

const pluginsAPI = {
  list: () => ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_LIST),

  readDirectory: (pluginId: string, locationId: string | null) =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_READ_DIR, pluginId, locationId),

  resolveLocation: (pluginId: string, input: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_RESOLVE_LOC, pluginId, input),

  getSupportedOperations: (pluginId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_GET_OPS, pluginId),

  executeOperation: (pluginId: string, op: unknown) =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_EXEC_OP, pluginId, op),

  exists: (pluginId: string, entryId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_EXISTS, pluginId, entryId),

  statEntry: (
    pluginId: string,
    entryId: string
  ): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean; fileId?: string } | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_STAT, pluginId, entryId),

  getSize: (pluginId: string, entryId: string): Promise<number> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_GET_SIZE, pluginId, entryId)
}

const utilAPI = {
  calcFolderSize: (folderPath: string): Promise<number> =>
    ipcRenderer.invoke(IPC_CHANNELS.CALC_FOLDER_SIZE, folderPath),

  runDetached: (command: string, cwd: string, shell?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_DETACHED, command, cwd, shell),

  runInTerminal: (
    command: string,
    cwd: string,
    opts?: { shell?: string; terminal?: string }
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.RUN_IN_TERMINAL, command, cwd, opts),

  readFileContent: (
    filePath: string,
    maxBytes?: number
  ): Promise<{ content: string; isBinary: boolean; totalSize: number; truncated: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.READ_FILE_CONTENT, filePath, maxBytes),

  searchFiles: (
    rootPath: string,
    pattern: string,
    contentPattern: string,
    maxResults?: number,
    searchId?: string
  ): Promise<Array<{ path: string; name: string; isDirectory: boolean; size: number }>> =>
    ipcRenderer.invoke(
      IPC_CHANNELS.SEARCH_FILES,
      rootPath,
      pattern,
      contentPattern,
      maxResults,
      searchId
    ),

  /** Stop the search started with this searchId; it resolves with what it found so far. */
  cancelSearch: (searchId: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.CANCEL_SEARCH, searchId),

  /** Editor → other windows: this entry was just saved. */
  notifyEntrySaved: (pluginId: string, entryId: string): void =>
    ipcRenderer.send(IPC_CHANNELS.ENTRY_SAVED, pluginId, entryId),

  onEntrySaved: (callback: (pluginId: string, entryId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, pluginId: string, entryId: string): void =>
      callback(pluginId, entryId)
    ipcRenderer.on(IPC_CHANNELS.ENTRY_SAVED, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.ENTRY_SAVED, handler)
    }
  },

  copySingleFile: (sourcePath: string, destPath: string, isDirectory: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.COPY_SINGLE_FILE, sourcePath, destPath, isDirectory),

  moveSingleFile: (sourcePath: string, destPath: string, isDirectory: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.MOVE_SINGLE_FILE, sourcePath, destPath, isDirectory),

  deleteSingle: (targetPath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.DELETE_SINGLE, targetPath),

  checkExists: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHECK_EXISTS, filePath),

  getFileInfo: (filePath: string): Promise<{ size: number; modifiedAt: number; isDirectory: boolean } | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_FILE_INFO, filePath),

  isArchive: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.IS_ARCHIVE, filePath),

  getArchiveFormats: (): Promise<Array<{ label: string; extensions: string[]; primaryExtension: string; supportsWrite: boolean }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.ARCHIVE_FORMATS),

  openFile: (filePath: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_FILE, filePath),

  openViewerWindow: (pluginId: string, entryId: string, fileName: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_VIEWER_WINDOW, pluginId, entryId, fileName),

  openEditorWindow: (pluginId: string, entryId: string, fileName: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OPEN_EDITOR_WINDOW, pluginId, entryId, fileName),

  readFileChunk: (filePath: string, offset: number, length: number): Promise<{ data: string; bytesRead: number; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.READ_FILE_CHUNK, filePath, offset, length),

  getFileSize: (filePath: string): Promise<number> =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_FILE_SIZE, filePath),

  readEntryContent: (pluginId: string, entryId: string, offset?: number, length?: number): Promise<{ data: string | Buffer; totalSize: number; isBinary: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.READ_ENTRY_CONTENT, pluginId, entryId, offset || 0, length),

  saveFile: (
    filePath: string,
    content: string
  ): Promise<{ success: boolean; error?: string; bytesWritten?: number }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SAVE_FILE, filePath, content),

  /** Save editor content through any plugin (local, sftp, smb, s3, archive, …). */
  saveEntryContent: (
    pluginId: string,
    entryId: string,
    content: string
  ): Promise<{ success: boolean; bytesWritten?: number; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SAVE_ENTRY_CONTENT, pluginId, entryId, content),

  showContextMenu: (items: Array<{ label: string; id: string; separator?: boolean }>): Promise<string | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.SHOW_CONTEXT_MENU, items),

  showFileProperties: (filePath: string): Promise<{ success: boolean; error?: string; fallback?: 'showItemInFolder' }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SHOW_FILE_PROPERTIES, filePath),

  getDiskSpace: (pluginId: string, locationId: string): Promise<{ free: number; total: number }> =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_DISK_SPACE, pluginId, locationId),

  getHomeDir: (): Promise<string> => ipcRenderer.invoke('util:getHomeDir'),

  /** Absolute path of a File dropped from the OS (Electron 32+ removed File.path). */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  encryptString: (text: string): Promise<string> =>
    ipcRenderer.invoke('util:encryptString', text),

  decryptString: (data: string): Promise<string> =>
    ipcRenderer.invoke('util:decryptString', data),

  sftpConnect: (host: string, port: number, username: string, password?: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.SFTP_CONNECT, host, port, username, password),

  sftpDisconnect: (connId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SFTP_DISCONNECT, connId),

  sftpListConnections: (): Promise<string[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.SFTP_LIST_CONNECTIONS),

  s3Connect: (bucket: string, region: string, accessKeyId: string, secretAccessKey: string, label?: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.S3_CONNECT, bucket, region, accessKeyId, secretAccessKey, label),

  s3Disconnect: (connId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.S3_DISCONNECT, connId),

  smbConnect: (host: string, share: string | undefined, username: string, password: string, domain?: string, label?: string): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.SMB_CONNECT, host, share, username, password, domain, label),

  smbDisconnect: (connId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SMB_DISCONNECT, connId),

  pluginScan: (): Promise<Array<{ id: string; name: string; version: string; description: string; path: string; enabled: boolean; error?: string }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_SCAN),

  pluginLoad: (pluginDir: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_LOAD, pluginDir),

  pluginUnload: (pluginId: string): Promise<{ success: boolean }> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_UNLOAD, pluginId),

  pluginGetDir: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_GET_DIR),

  /**
   * Long copies must not hold a single invoke open (progress IPC dies).
   * Main starts the copy and returns immediately; we wait for STREAM_COPY_DONE.
   */
  streamCopyFile: (
    sourcePluginId: string,
    sourceEntryId: string,
    destPluginId: string,
    destLocationId: string,
    destFileName: string,
    transferId?: string
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> => {
    const tid =
      transferId ||
      `xfer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

    return new Promise((resolve, reject) => {
      const onDone = (
        _event: Electron.IpcRendererEvent,
        payload: {
          transferId: string
          result: { success: boolean; bytesWritten: number; error?: string }
        }
      ): void => {
        if (payload.transferId !== tid) return
        ipcRenderer.removeListener(IPC_CHANNELS.STREAM_COPY_DONE, onDone)
        resolve(payload.result)
      }

      ipcRenderer.on(IPC_CHANNELS.STREAM_COPY_DONE, onDone)

      ipcRenderer
        .invoke(
          IPC_CHANNELS.STREAM_COPY_FILE,
          sourcePluginId,
          sourceEntryId,
          destPluginId,
          destLocationId,
          destFileName,
          tid
        )
        .then((start: { started?: boolean; transferId?: string } | undefined) => {
          if (!start || start.started !== true) {
            ipcRenderer.removeListener(IPC_CHANNELS.STREAM_COPY_DONE, onDone)
            reject(new Error('Stream copy failed to start'))
          }
        })
        .catch((err: unknown) => {
          ipcRenderer.removeListener(IPC_CHANNELS.STREAM_COPY_DONE, onDone)
          reject(err)
        })
    })
  },

  cancelStreamCopy: (transferId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.CANCEL_STREAM_COPY, transferId),

  getStreamCopyProgress: (transferId: string): Promise<number> =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_STREAM_COPY_PROGRESS, transferId),

  extractFromArchive: (archivePath: string, internalPath: string, destDir: string): Promise<{ success: boolean; error?: string; extractedCount: number }> =>
    ipcRenderer.invoke(IPC_CHANNELS.EXTRACT_FROM_ARCHIVE, archivePath, internalPath, destDir),

  onCopyFileProgress: (callback: (bytesCopied: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, bytesCopied: number): void =>
      callback(bytesCopied)
    ipcRenderer.on(IPC_CHANNELS.COPY_FILE_PROGRESS, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.COPY_FILE_PROGRESS, handler)
  },

  onExtractProgress: (
    callback: (progress: {
      currentFile: string
      filesDone: number
      bytesDone: number
      currentFileBytes?: number
      currentFileSize?: number
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: {
        currentFile: string
        filesDone: number
        bytesDone: number
        currentFileBytes?: number
        currentFileSize?: number
      }
    ): void => callback(progress)
    ipcRenderer.on(IPC_CHANNELS.EXTRACT_PROGRESS, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EXTRACT_PROGRESS, handler)
  },

  enumerateFiles: (
    pluginId: string,
    entryIds: string[],
    destDir: string,
    options?: { operation?: 'copy' | 'move'; destinationPluginId?: string }
  ): Promise<Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string; isSymlink?: boolean }>> =>
    ipcRenderer.invoke(IPC_CHANNELS.ENUMERATE_FILES, pluginId, entryIds, destDir, options),

  startNativeDrag: (filePaths: string[]): void =>
    ipcRenderer.send(IPC_CHANNELS.NATIVE_DRAG_START, filePaths),

  onDrivesChanged: (callback: () => void) => {
    const handler = () => callback()
    ipcRenderer.on(IPC_CHANNELS.DRIVES_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.DRIVES_CHANGED, handler)
  },

  watchDirectories: (dirs: string[]): void => ipcRenderer.send(IPC_CHANNELS.WATCH_DIRS, dirs),

  onDirectoryChanged: (callback: (dir: string) => void) => {
    const handler = (_e: unknown, dir: string): void => callback(dir)
    ipcRenderer.on(IPC_CHANNELS.DIR_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.DIR_CHANGED, handler)
  }
}

const storeAPI = {
  get: (key: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.STORE_GET, key),

  set: (key: string, value: unknown): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.STORE_SET, key, value)
}

const updateAPI = {
  checkForUpdates: (): Promise<{ updateAvailable: boolean; version?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.CHECK_FOR_UPDATES),

  downloadUpdate: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_UPDATE),

  quitAndInstall: (): void =>
    ipcRenderer.send(IPC_CHANNELS.QUIT_AND_INSTALL),

  onUpdateStatus: (callback: (status: { type: string; data?: any }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: any) => callback(status)
    ipcRenderer.on('update:status', handler)
    return () => ipcRenderer.removeListener('update:status', handler)
  },

  setAutoDownload: (enabled: boolean) => {
    ipcRenderer.send('update:setAutoDownload', enabled)
  }
}

/**
 * Window close handshake (main/index.ts). Before the main window closes, the
 * main process asks the renderer to write its pending state; it closes once
 * the renderer answers (or after a timeout).
 */
export const APP_FLUSH_STATE = 'app:flush-state'
export const APP_STATE_FLUSHED = 'app:state-flushed'

const appAPI = {
  /** Register the "save everything now" handler; returns an unsubscribe. */
  onFlushState: (flush: () => Promise<void> | void): (() => void) => {
    const handler = (): void => {
      Promise.resolve()
        .then(flush)
        .catch(() => undefined)
        .finally(() => ipcRenderer.send(APP_STATE_FLUSHED))
    }
    ipcRenderer.on(APP_FLUSH_STATE, handler)
    return () => ipcRenderer.removeListener(APP_FLUSH_STATE, handler)
  }
}

const cmdAPI = {
  start: (runId: string, opts: CmdStartOptions): Promise<{ shell: string } | { error: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.CMD_START, runId, opts),

  stop: (runId: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.CMD_STOP, runId),

  onEvent: (callback: (ev: CmdRunEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ev: CmdRunEvent): void => callback(ev)
    ipcRenderer.on(IPC_CHANNELS.CMD_DATA, handler)
    ipcRenderer.on(IPC_CHANNELS.CMD_EXIT, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.CMD_DATA, handler)
      ipcRenderer.removeListener(IPC_CHANNELS.CMD_EXIT, handler)
    }
  },

  completePath: (cwd: string, dirPart: string, base: string): Promise<CmdPathCompletion[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.CMD_COMPLETE_PATH, cwd, dirPart, base),

  listCommands: (): Promise<string[]> => ipcRenderer.invoke(IPC_CHANNELS.CMD_LIST_COMMANDS),

  shellInfo: (override?: string): Promise<{ shell: string; kind: 'posix' | 'powershell' | 'cmd' }> =>
    ipcRenderer.invoke(IPC_CHANNELS.CMD_SHELL_INFO, override)
}

const api = {
  cmd: cmdAPI,
  plugins: pluginsAPI,
  util: utilAPI,
  store: storeAPI,
  update: updateAPI,
  app: appAPI
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore
  window.electron = electronAPI
  // @ts-ignore
  window.api = api
}
