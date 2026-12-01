import { describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { flatpakAppId, runningSandboxedApps } from '../main/ipc/flatpak'
import { classifyDrop } from '../renderer/src/utils/drop-classify'

const script = path.resolve(__dirname, '../../resources/linux-portal-export.py')

// A Flatpak drop target (Telegram without filesystem access) cannot open a
// host path and reports "the file is empty"; drags carry portal paths instead.
describe('drag into sandboxed apps', () => {
  it('reads the app id of a Flatpak instance', () => {
    expect(flatpakAppId('[Application]\nname=org.telegram.desktop\nruntime=runtime/org.gnome.Platform/x86_64/51\n')).toBe(
      'org.telegram.desktop'
    )
    expect(flatpakAppId('[Instance]\nname=not-the-app\n')).toBeNull()
    expect(flatpakAppId('')).toBeNull()
  })

  it('lists each running sandboxed app once', async () => {
    const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-runtime-'))
    try {
      expect(runningSandboxedApps(runtime)).toEqual([])
      const add = async (instance: string, info: string | null): Promise<void> => {
        await fs.mkdir(path.join(runtime, '.flatpak', instance), { recursive: true })
        if (info !== null) await fs.writeFile(path.join(runtime, '.flatpak', instance, 'info'), info)
      }
      await add('1', '[Application]\nname=org.telegram.desktop\n')
      await add('2', '[Application]\nname=org.telegram.desktop\n')
      await add('3', '[Application]\nname=md.obsidian.Obsidian\n')
      await add('4', null) // instance exiting: no info file
      expect(runningSandboxedApps(runtime).sort()).toEqual(['md.obsidian.Obsidian', 'org.telegram.desktop'])
    } finally {
      await fs.rm(runtime, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform !== 'linux')('export keeps the originals when no app needs the portal', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sc-drag-'))
    const file = path.join(dir, 'note.txt')
    await fs.writeFile(file, 'not empty\n')
    try {
      const run = (...args: string[]): string[] => {
        const result = spawnSync('python3', [script, ...args], { encoding: 'utf8' })
        expect(result.status).toBe(0)
        return (JSON.parse(result.stdout) as { paths: string[] }).paths
      }
      expect(run('', file)).toEqual([file])
      expect(run('', file, path.join(dir, 'gone.txt'))).toEqual([file])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('a drop of our own rows carrying portal paths is still internal', () => {
    const drag = { isDragging: true, draggedEntries: [{ id: '/home/u/a.pdf' }, { id: '/home/u/dir' }] }
    expect(classifyDrop(drag, ['/run/user/1000/doc/9ff4c59a/a.pdf', '/run/user/1000/doc/c5bf4d85/dir'])).toBe('internal')
    expect(classifyDrop(drag, ['/run/user/1000/doc/9ff4c59a/a.pdf', '/home/u/dir'])).toBe('internal')
    expect(classifyDrop(drag, ['/run/user/1000/doc/9ff4c59a/b.pdf', '/home/u/dir'])).toBe('external')
    expect(classifyDrop(drag, ['/tmp/doc/9ff4c59a/a.pdf', '/home/u/dir'])).toBe('external')
  })
})
