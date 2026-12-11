import { app, shell, BrowserWindow, Menu, ipcMain } from 'electron'
// Must be set before app is ready so dev and production builds share the same userData path
app.setName('something-commander')
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { registerAllIPC, registerWindowForUpdater } from './ipc'
import { pluginManager } from './plugins/plugin-manager'
import { LocalFilesystemPlugin } from './plugins/local-filesystem'
import { ArchivePlugin } from './plugins/archive'
import { SftpPlugin } from './plugins/sftp'
import { S3Plugin } from './plugins/s3'
import { SmbPlugin } from './plugins/smb'
import { loadAllPlugins } from './plugins/plugin-loader'
import { initializeUpdater } from './updater'
import { loadWindowState, saveWindowState } from './window-state'

/** Close handshake channels — the same literals as preload/index.ts. */
const APP_FLUSH_STATE = 'app:flush-state'
const APP_STATE_FLUSHED = 'app:state-flushed'
/** How long a closing window waits for the renderer to save its state. */
const FLUSH_TIMEOUT_MS = 1500

/** Set by before-quit: a close that the handshake held belongs to a quit. */
let quitRequested = false
app.on('before-quit', () => {
  quitRequested = true
})

function createWindow(): BrowserWindow {
  const restored = loadWindowState()
  /** The renderer answered (or timed out): let the next close through. */
  let stateFlushed = false
  let flushPending = false

  const mainWindow = new BrowserWindow({
    width: restored.width,
    height: restored.height,
    x: restored.x,
    y: restored.y,
    minWidth: 800,
    minHeight: 500,
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  if (restored.maximized) {
    mainWindow.maximize()
  }

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // Persist geometry (F-11): debounced during live resize/move, final save on close.
  let saveBoundsTimer: NodeJS.Timeout | null = null
  const scheduleBoundsSave = (): void => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer)
    saveBoundsTimer = setTimeout(() => saveWindowState(mainWindow), 500)
  }
  mainWindow.on('resize', scheduleBoundsSave)
  mainWindow.on('move', scheduleBoundsSave)
  mainWindow.on('close', (event) => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer)
    saveWindowState(mainWindow)
    // Close handshake: hold the first close until the renderer has written
    // its pending state (layout persistence saves on a debounce — a quit
    // within it used to lose the last navigation, tab, cursor and active
    // panel). Bounded by a timeout so a hung renderer cannot block quitting.
    if (stateFlushed) return
    const contents = mainWindow.webContents
    if (contents.isDestroyed() || contents.isCrashed()) return
    event.preventDefault()
    if (flushPending) return
    flushPending = true
    const finish = (): void => {
      clearTimeout(timer)
      ipcMain.removeListener(APP_STATE_FLUSHED, onFlushed)
      stateFlushed = true
      flushPending = false
      if (mainWindow.isDestroyed()) return
      // A quit (F10, Cmd+Q, app.quit) was cancelled by preventDefault: resume it.
      if (quitRequested) app.quit()
      else mainWindow.close()
    }
    const onFlushed = (e: Electron.IpcMainEvent): void => {
      if (e.sender === contents) finish()
    }
    const timer = setTimeout(finish, FLUSH_TIMEOUT_MS)
    ipcMain.on(APP_STATE_FLUSHED, onFlushed)
    contents.send(APP_FLUSH_STATE)
  })

  // Forward renderer console messages to main process stdout
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const levels = ['DEBUG', 'INFO', 'WARN', 'ERROR']
    console.log(`[Renderer ${levels[level] || level}] ${message} (${sourceId}:${line})`)
  })

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error(`[Renderer] Failed to load: ${errorCode} ${errorDescription}`)
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.something-commander')

  // Remove default Electron menu to prevent Alt+key conflicts
  Menu.setApplicationMenu(null)

  // electron-toolkit's watchWindowShortcuts swallows Ctrl+R in packaged builds
  // (to block page reloads) — but Ctrl+R is "reread folder" here, and with no
  // application menu there is no reload accelerator to block. Only wire it up
  // in development, where its F12 devtools toggle is useful.
  app.on('browser-window-created', (_, window) => {
    if (is.dev) optimizer.watchWindowShortcuts(window)
  })

  // The app is a single page: nothing should ever navigate a window away
  // (a file dropped outside a drop target would otherwise replace the UI
  // with that file). Dev-server reloads of the same origin stay allowed.
  // Right-click on text: Electron shows nothing by default. Text fields get
  // Cut / Copy / Paste / Select All, selected text elsewhere (the viewer,
  // quick view) gets Copy. The app's own menus (file rows) call
  // preventDefault in the page, which keeps this one from opening.
  app.on('web-contents-created', (_, contents) => {
    contents.on('context-menu', (_e, params) => {
      const { editFlags, isEditable, selectionText } = params
      const items: Electron.MenuItemConstructorOptions[] = []
      if (isEditable) {
        items.push(
          { role: 'undo', enabled: editFlags.canUndo },
          { role: 'redo', enabled: editFlags.canRedo },
          { type: 'separator' },
          { role: 'cut', enabled: editFlags.canCut },
          { role: 'copy', enabled: editFlags.canCopy },
          { role: 'paste', enabled: editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', enabled: editFlags.canSelectAll }
        )
      } else if (selectionText.trim()) {
        items.push({ role: 'copy' })
      }
      if (items.length === 0) return
      const win = BrowserWindow.fromWebContents(contents)
      Menu.buildFromTemplate(items).popup(win ? { window: win } : undefined)
    })
  })

  app.on('web-contents-created', (_, contents) => {
    contents.on('will-navigate', (event, url) => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl && url.startsWith(devUrl)) return
      event.preventDefault()
    })
  })

  // Register plugins and IPC before creating the window so everything
  // is ready when the renderer starts making IPC calls.
  // The archive plugin needs to reach other plugins for remote archives, so it
  // takes the plugin manager as a host via DI.
  pluginManager.register(new LocalFilesystemPlugin({ trashItem: (p) => shell.trashItem(p) }))
  pluginManager.register(new ArchivePlugin(pluginManager))
  pluginManager.register(new SftpPlugin())
  pluginManager.register(new S3Plugin())
  pluginManager.register(new SmbPlugin())
  await pluginManager.initializeAll()

  registerAllIPC()

  // Initialize auto-updater (respects settings from renderer side)
  initializeUpdater()

  // Load external plugins (non-blocking for window creation)
  loadAllPlugins().then((externalPlugins) => {
    for (const p of externalPlugins) {
      if (p.error) console.warn(`[Plugin] Failed to load ${p.id}: ${p.error}`)
    }
  })

  const win = createWindow()
  registerWindowForUpdater(win)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const w = createWindow()
      registerWindowForUpdater(w)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', async () => {
  await pluginManager.disposeAll()
})
