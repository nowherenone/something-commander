import { app, ipcMain, BrowserWindow, Menu, nativeImage, shell, safeStorage } from 'electron'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import * as os from 'os'
import * as path from 'path'
import { exec, spawn } from 'child_process'
import { IPC_CHANNELS } from '@shared/types/ipc-channels'
import { pluginManager } from '../plugins/plugin-manager'
import { DirWatcher } from './dir-watch'
import { cancelAllCommands, cancelCommand, runCommand } from './command-runner'
import { unsupportedArchiveKind } from '../plugins/archive/utils'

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

  // Command line: no time limit, stdin closed, cancellable (see command-runner).
  ipcMain.handle(
    IPC_CHANNELS.RUN_COMMAND,
    (_event, command: string, cwd: string, shellOverride?: string, runId?: string) =>
      runCommand(command, { cwd, shell: shellOverride || undefined, runId })
  )
  ipcMain.handle(IPC_CHANNELS.CANCEL_COMMAND, (_event, runId: string) => cancelCommand(runId))
  app.once('before-quit', cancelAllCommands)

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
    // startDrag's uri-list has no CRLF and no file bytes. Targets that read
    // the file handle then save a 0-byte file ("the file is empty").
    const electronDrag = (): void => {
      if (event.sender.isDestroyed()) return
      event.sender.startDrag({ file: paths[0], files: paths, icon: getDragIcon() })
    }
    if (process.platform === 'linux' && dragFilesOnLinux(paths, electronDrag)) return
    electronDrag()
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

function linuxDragScript(): string | null {
  const candidates = [
    path.join(process.resourcesPath, 'linux-file-drag.py'),
    path.join(app.getAppPath(), 'resources', 'linux-file-drag.py'),
    path.join(__dirname, '../../resources/linux-file-drag.py')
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

/** A helper that dies this fast never got as far as starting a drag. */
const LINUX_DRAG_STARTUP_MS = 400

/**
 * Hand the drag to the GTK helper. Returns false when the helper can't be
 * launched (caller falls back to startDrag right away).
 *
 * The helper runs for as long as the user holds the drag, so it must not be
 * waited on synchronously: a blocked main process can't answer the drag
 * protocol, which made our own window refuse the very drop being dragged
 * (panel to panel) and froze the UI for the duration.
 */
function dragFilesOnLinux(paths: string[], fallback: () => void): boolean {
  const script = linuxDragScript()
  if (!script) return false
  try {
    const startedAt = Date.now()
    const child = spawn('python3', [script, ...paths], { stdio: 'ignore' })
    let settled = false
    const failedEarly = (): void => {
      if (settled) return
      settled = true
      // Only worth falling back while the mouse button is plausibly still down.
      if (Date.now() - startedAt < LINUX_DRAG_STARTUP_MS) fallback()
    }
    child.on('error', failedEarly)
    child.on('exit', (code) => {
      if (code === 0) settled = true
      else failedEarly()
    })
    return true
  } catch {
    return false
  }
}

function commandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    exec(`command -v ${cmd}`, (err) => resolve(!err))
  })
}

function spawnDetached(cmd: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
      child.on('error', () => resolve(false))
      child.unref()
      resolve(true)
    } catch {
      resolve(false)
    }
  })
}

async function showFilePropertiesWindows(filePath: string): Promise<{ success: boolean; error?: string }> {
  const escaped = filePath.replace(/'/g, "''")
  return new Promise((resolve) => {
    exec(
      `powershell -NoProfile -Command "$shell = New-Object -ComObject Shell.Application; $item = Get-Item -LiteralPath '${escaped}'; $folder = $shell.Namespace($item.DirectoryName); $folderItem = $folder.ParseName($item.Name); $folderItem.InvokeVerb('properties')"`,
      { timeout: 10000 },
      (err) => {
        if (err) resolve({ success: false, error: String(err) })
        else resolve({ success: true })
      }
    )
  })
}

async function showFilePropertiesMac(filePath: string): Promise<{ success: boolean; error?: string }> {
  const escaped = filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return new Promise((resolve) => {
    exec(
      `osascript -e 'tell application "Finder" to open information window of (POSIX file "${escaped}" as alias)'`,
      { timeout: 10000 },
      (err) => {
        if (err) resolve({ success: false, error: String(err) })
        else resolve({ success: true })
      }
    )
  })
}

async function showFilePropertiesLinux(filePath: string): Promise<{ success: boolean; error?: string }> {
  const uri = `file://${encodeURI(filePath)}`
  const attempts: Array<[string, string[]]> = [
    ['nautilus', ['--show-properties', uri]],
    ['nemo', ['--show-properties', uri]],
    ['caja', ['--show-properties', uri]],
    ['pcmanfm-qt', ['--show-properties', filePath]],
    ['pcmanfm', ['--show-properties', filePath]]
  ]

  for (const [cmd, args] of attempts) {
    if (await commandExists(cmd)) {
      const ok = await spawnDetached(cmd, args)
      if (ok) return { success: true }
    }
  }

  if (await commandExists('dbus-send')) {
    const ok = await spawnDetached('dbus-send', [
      '--print-reply',
      '--dest=org.kde.dolphin',
      '/dolphin',
      'org.kde.dolphin.showItemInfo',
      `string:${uri}`
    ])
    if (ok) return { success: true }
  }

  return { success: false, error: 'No supported file manager found' }
}

async function showFileProperties(filePath: string): Promise<{ success: boolean; error?: string }> {
  const resolved = path.resolve(filePath)
  try {
    await fs.access(resolved)
  } catch {
    return { success: false, error: 'File not found' }
  }

  if (process.platform === 'win32') return showFilePropertiesWindows(resolved)
  if (process.platform === 'darwin') return showFilePropertiesMac(resolved)
  return showFilePropertiesLinux(resolved)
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
