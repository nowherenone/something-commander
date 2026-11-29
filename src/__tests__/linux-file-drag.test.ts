import { describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { pathToFileURL } from 'url'

const script = path.resolve(__dirname, '../../resources/linux-file-drag.py')

describe('linux file drag payload', () => {
  // The drag helper is Linux-only (GTK); its URIs are percent-encoded by
  // urllib's quote(), which matches pathToFileURL rather than a raw file:// join.
  it.skipIf(process.platform !== 'linux')('offers a terminated URI and the real file bytes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-drag-'))
    const file = path.join(dir, 'note.txt')
    const body = 'not empty\n'
    await fs.writeFile(file, body)
    try {
      const result = spawnSync('python3', [script, '--dump', file], { encoding: 'utf8' })
      expect(result.status).toBe(0)
      const payload = JSON.parse(result.stdout) as {
        uri_list: string
        plain: string
        gnome: string
        octet_len: number
        direct_save: boolean
      }
      const uri = pathToFileURL(file).href
      expect(payload.uri_list).toBe(`${uri}\r\n`)
      expect(payload.plain).toBe(file)
      expect(payload.gnome).toBe(`copy\n${uri}\n`)
      expect(payload.octet_len).toBe(Buffer.byteLength(body))
      expect(payload.direct_save).toBe(true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  // A Flatpak target (e.g. Telegram with no filesystem access) cannot open a
  // host path, so the helper must recognise one and export via the portal.
  const appOf = (arg: string): string | null => {
    const result = spawnSync('python3', [script, '--app-of', arg], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    return (JSON.parse(result.stdout) as { app: string | null }).app
  }

  it.skipIf(process.platform !== 'linux')('recognises a sandboxed drop target by its Flatpak app id', () => {
    expect(
      appOf('cgroup:0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-flatpak-org.telegram.desktop-688317.scope')
    ).toBe('org.telegram.desktop')
    expect(appOf('info:[Application]\nname=org.telegram.desktop\nruntime=runtime/org.gnome.Platform/x86_64/51\n')).toBe(
      'org.telegram.desktop'
    )
    expect(appOf('cgroup:0::/user.slice/user-1000.slice/session-2.scope')).toBeNull()
    expect(appOf('info:[Instance]\nname=not-the-app\n')).toBeNull()
    // This test runner is not sandboxed: its drops keep the real paths.
    expect(appOf(String(process.pid))).toBeNull()
  })
})
