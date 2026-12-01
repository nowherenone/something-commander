import { app, ipcMain, BrowserWindow, Menu, nativeImage, shell, safeStorage } from 'electron'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import * as path from 'path'
import { exec, execFile } from 'child_process'
import { IPC_CHANNELS } from '@shared/types/ipc-channels'
import { pluginManager } from '../plugins/plugin-manager'
import { DirWatcher } from './dir-watch'
import { runningSandboxedApps } from './flatpak'
import { unsupportedArchiveKind } from '../plugins/archive/utils'
import { openWindowsProperties, openMacProperties, openLinuxProperties, type PropertiesResult } from './file-properties'

let dragIconCache: Electron.NativeImage | null = null

function getDragIcon(): Electron.NativeImage {
  if (dragIconCache) return dragIconCache
  // 16x16 file icon PNG — startDrag requires a non-empty image
  dragIconCache = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9h' +
    'AAAAJ0lEQVR4nGNgoCY4ceLEf2IwXgM+fPhwBx8eNWDUgJFiAEWZiRwAAMAs84RE7n75' +
    'AAAAAElFTkSuQmCC'
  )
  return dragIconCache
}

/** System-level handlers: open, context menus, disk space, shell commands, drag. */
export function registerSystemIPC(): void {
  ipcMain.handle(IPC_CHANNELS.OPEN_FILE, async (_event, filePath: string) => {
    // empty string = success, otherwise a message for the user
    const failure = await shell.openPath(filePath)
    const kind = unsupportedArchiveKind(filePath)
    if (kind) {
      // An archive this app cannot browse: say so instead of doing nothing visible.
      return failure
        ? `${kind} archives are not supported, and no application is set up to open them.`
        : `${kind} archives are not supported here — opened with the system application instead.`
    }
    return failure
  })

  ipcMain.handle(IPC_CHANNELS.SHOW_FILE_PROPERTIES, async (_event, filePath: string) => {
    return showFileProperties(filePath)
  })

  // Home directory for the default panel landing page (UX plan F-12).
  ipcMain.handle('util:getHomeDir', () => os.homedir())

  ipcMain.handle(
    IPC_CHANNELS.SHOW_CONTEXT_MENU,
    (event, items: Array<{ label: string; id: string; separator?: boolean }>) => {
      return new Promise<string | null>((resolve) => {
        const template = items.map((item) => {
          if (item.separator) return { type: 'separator' as const }
          return { label: item.label, click: () => resolve(item.id) }
        })
        const menu = Menu.buildFromTemplate(template)
        const win = BrowserWindow.fromWebContents(event.sender)
        menu.popup({ window: win || undefined })
        menu.on('menu-will-close', () => {
          setTimeout(() => resolve(null), 100)
        })
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.GET_DISK_SPACE, async (_event, pluginIdOrPath: string, maybeLocationId?: string) => {
    // Support new signature getDiskSpace(pluginId, locationId) and old getDiskSpace(path)
    let pluginId: string | undefined
    let locationId: string
    if (maybeLocationId !== undefined) {
      pluginId = pluginIdOrPath
      locationId = maybeLocationId
    } else {
      locationId = pluginIdOrPath
    }

    // Let the owning plugin provide disk space if it implements it
    if (pluginId) {
      try {
        const plugin = pluginManager.get(pluginId)
        if (plugin && typeof plugin.getDiskSpace === 'function') {
          const result = await plugin.getDiskSpace(locationId)
          if (result && typeof result.total === 'number' && result.total > 0) {
            return result
          }
        }
      } catch {
        // fall through to legacy local logic
      }
    }

    // Legacy local filesystem behavior (used for local drives/paths)
    try {
      if (process.platform === 'win32') {
        // PowerShell gives the most accurate numbers for mapped drives
        const driveLetter = locationId.charAt(0).toUpperCase()
        return new Promise<{ free: number; total: number }>((resolve) => {
          exec(
            `powershell -Command "(Get-PSDrive ${driveLetter}).Free,(Get-PSDrive ${driveLetter}).Used"`,
            { timeout: 5000 },
            (err, stdout) => {
              if (err) return resolve({ free: 0, total: 0 })
              const lines = stdout.trim().split(/\r?\n/).map((s) => parseInt(s.trim(), 10))
              const free = lines[0] || 0
              const used = lines[1] || 0
              resolve({ free, total: free + used })
            }
          )
        })
      }
      const stats = await fs.statfs(locationId)
      return {
        free: Number(stats.bavail) * Number(stats.bsize),
        total: Number(stats.blocks) * Number(stats.bsize)
      }
    } catch {
      return { free: 0, total: 0 }
    }
  })

  // Secure string storage for passwords/credentials using OS keychain/credential vault
  ipcMain.handle('util:encryptString', async (_event, text: string) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) {
        return text || ''
      }
      const buf = safeStorage.encryptString(text || '')
      return buf.toString('base64')
    } catch {
      return text || ''
    }
  })

  ipcMain.handle('util:decryptString', async (_event, data: string) => {
    try {
      if (!safeStorage.isEncryptionAvailable() || !data) {
        return data || ''
      }
      const buf = Buffer.from(data, 'base64')
      return safeStorage.decryptString(buf)
    } catch {
      // Decryption failed (e.g. data was plain text or from different machine) -> return as-is
      return data || ''
    }
  })

  // Command line (streaming cmd:* runs, util:runDetached) lives in command-ipc.ts.

  // A viewer/editor window saved a file: tell the other windows so a panel
  // showing that archive (which no folder watcher covers) can reread it.
  ipcMain.on(IPC_CHANNELS.ENTRY_SAVED, (event, pluginId: string, entryId: string) => {
    if (typeof pluginId !== 'string' || typeof entryId !== 'string') return
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.id === event.sender.id) continue
      win.webContents.send(IPC_CHANNELS.ENTRY_SAVED, pluginId, entryId)
    }
  })

  ipcMain.on(IPC_CHANNELS.NATIVE_DRAG_START, (event, filePaths: string[]) => {
    const paths = localDragPaths(filePaths)
    if (paths.length === 0) return
    const drag = (files: string[]): void => {
      if (event.sender.isDestroyed()) return
      event.sender.startDrag({ file: files[0], files, icon: getDragIcon() })
    }
    const apps = process.platform === 'linux' ? runningSandboxedApps() : []
    if (apps.length === 0) {
      drag(paths)
      return
    }
    // A Flatpak drop target cannot open host paths ("the file is empty"):
    // carry document-portal paths that every running sandboxed app can open.
    void portalPaths(paths, apps).then(drag)
  })

  setupDriveWatchers()

  // One watcher set per window: the renderer sends the folders its panels show.
  const dirWatchers = new Map<number, DirWatcher>()
  ipcMain.on(IPC_CHANNELS.WATCH_DIRS, (event, dirs: string[]) => {
    const sender = event.sender
    let watcher = dirWatchers.get(sender.id)
    if (!watcher) {
      watcher = new DirWatcher((dir) => {
        if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.DIR_CHANGED, dir)
      })
      dirWatchers.set(sender.id, watcher)
      const id = sender.id
      sender.once('destroyed', () => {
        dirWatchers.get(id)?.close()
        dirWatchers.delete(id)
      })
    }
    watcher.setWatched(Array.isArray(dirs) ? dirs.filter((d) => typeof d === 'string') : [])
  })
}

function localDragPaths(filePaths: string[]): string[] {
  if (!Array.isArray(filePaths)) return []
  const out: string[] = []
  for (const raw of filePaths) {
    if (typeof raw !== 'string' || raw.length === 0) continue
    const resolved = path.resolve(raw)
    try {
      if (fsSync.existsSync(resolved)) out.push(resolved)
    } catch {
      // skip unreadable paths; one bad entry must not empty the whole drag
    }
  }
  return out
}

/** Paths the drag should carry; the originals on any trouble. */
function portalPaths(paths: string[], apps: string[]): Promise<string[]> {
  const script = portalExportScript()
  if (!script) return Promise.resolve(paths)
  return new Promise((resolve) => {
    execFile('python3', [script, apps.join(','), ...paths], { timeout: 1500 }, (err, stdout) => {
      try {
        const out = (JSON.parse(String(stdout)) as { paths?: unknown }).paths
        if (!err && Array.isArray(out) && out.length === paths.length && out.every((p) => typeof p === 'string')) {
          resolve(out as string[])
          return
        }
      } catch {
        // fall through
      }
      resolve(paths)
    })
  })
}

function portalExportScript(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'linux-portal-export.py'),
    path.join(app.getAppPath(), 'resources', 'linux-portal-export.py'),
    path.join(__dirname, '../../resources/linux-portal-export.py')
  ]
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate)) return candidate
    } catch {
      // keep looking
    }
  }
  return null
}

async function showFileProperties(filePath: string): Promise<PropertiesResult> {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('::')) {
    return { success: false, error: 'Properties are only available for local files' }
  }
  const resolved = path.resolve(filePath)
  try {
    await fs.access(resolved)
  } catch {
    return { success: false, error: 'File not found' }
  }

  if (process.platform === 'win32') return openWindowsProperties(resolved)
  if (process.platform === 'darwin') return openMacProperties(resolved)
  return openLinuxProperties(resolved, (p) => shell.showItemInFolder(p))
}

let driveWatchersSetup = false

function notifyDrivesChanged() {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.DRIVES_CHANGED)
    }
  })
}

function setupDriveWatchers() {
  if (driveWatchersSetup || process.platform === 'win32') return // Win handled differently or poll later
  driveWatchersSetup = true

  const user = os.userInfo().username
  const watchDirs = [
    '/mnt',
    `/media/${user}`,
    `/run/media/${user}`
  ]

  watchDirs.forEach((dir) => {
    try {
      fsSync.watch(dir, { persistent: true, recursive: false }, (eventType) => {
        // Debounce notifications
        if (eventType === 'rename' || eventType === 'change') {
          setTimeout(() => notifyDrivesChanged(), 800)
        }
      })
    } catch {
      // dir may not exist yet
    }
  })

  // Also poll occasionally for robustness (e.g. USB that doesn't trigger watch perfectly)
  setInterval(() => {
    // Only notify if we think something might have changed; simple version always notify on interval is noisy
    // For now, do nothing extra; watchers + menu open refresh is good enough
  }, 15000)
}
