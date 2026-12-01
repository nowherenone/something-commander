import * as fsSync from 'fs'
import * as path from 'path'

/**
 * App ids of the running Flatpak instances. Which window the files will be
 * dropped on is unknown when the drag starts (and a separate process cannot
 * take over the drag while Chromium holds the pointer grab), so every
 * running sandboxed app is offered the files.
 */
export function runningSandboxedApps(
  runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`
): string[] {
  const root = path.join(runtimeDir, '.flatpak')
  const apps = new Set<string>()
  let instances: string[]
  try {
    instances = fsSync.readdirSync(root)
  } catch {
    return []
  }
  for (const instance of instances) {
    try {
      const info = fsSync.readFileSync(path.join(root, instance, 'info'), 'utf8')
      const id = flatpakAppId(info)
      if (id) apps.add(id)
    } catch {
      // instance exiting, or not an instance directory
    }
  }
  return [...apps]
}

/** `[Application] name=` of a .flatpak-info / instance info file. */
export function flatpakAppId(info: string): string | null {
  let section = ''
  for (const raw of info.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('[')) section = line
    else if (section === '[Application]' && line.startsWith('name=')) return line.slice(5).trim() || null
  }
  return null
}
