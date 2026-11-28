import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { installAutoRefresh } from '../renderer/src/services/auto-refresh'
import { DirWatcher } from '../main/ipc/dir-watch'

function setTab(panelId: 'left' | 'right', patch: Record<string, unknown>): void {
  const panel = usePanelStore.getState()[panelId]
  usePanelStore.setState({
    [panelId]: {
      ...panel,
      tabs: panel.tabs.map((t) => (t.id === panel.activeTabId ? { ...t, ...patch } : t))
    }
  })
}

describe('panel auto-refresh', () => {
  let dirChanged: (dir: string) => void
  let watch: ReturnType<typeof vi.fn>
  let refresh: ReturnType<typeof vi.fn>
  let uninstall: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    watch = vi.fn()
    const util = window.api.util as unknown as Record<string, unknown>
    util.watchDirectories = watch
    util.onDirectoryChanged = (cb: (dir: string) => void) => {
      dirChanged = cb
      return () => {}
    }
    refresh = vi.fn().mockResolvedValue(undefined)
    usePanelStore.setState({ refresh } as never)
    setTab('left', { pluginId: 'local-filesystem', locationId: '/a', isLoading: false, renamingEntryId: null })
    setTab('right', { pluginId: 'local-filesystem', locationId: '/b', isLoading: false, renamingEntryId: null })
    uninstall = installAutoRefresh()
  })

  afterEach(() => {
    uninstall()
    vi.useRealTimers()
  })

  it('watches the folders both panels show and follows navigation', () => {
    expect(watch).toHaveBeenLastCalledWith(['/a', '/b'])
    setTab('right', { locationId: '/c' })
    expect(watch).toHaveBeenLastCalledWith(['/a', '/c'])
  })

  it('does not watch archives, network locations or the home page', () => {
    setTab('left', { pluginId: 'sftp', locationId: 'u@h/x' })
    setTab('right', { locationId: null })
    expect(watch).toHaveBeenLastCalledWith([])
  })

  it('rereads only the panel whose folder changed, coalescing bursts', () => {
    dirChanged('/b')
    dirChanged('/b')
    dirChanged('/b')
    vi.advanceTimersByTime(300)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith('right')
  })

  it('rereads both panels when they show the same folder', () => {
    setTab('right', { locationId: '/a' })
    dirChanged('/a')
    vi.advanceTimersByTime(300)
    expect(refresh.mock.calls.map((c) => c[0]).sort()).toEqual(['left', 'right'])
  })

  it('rereads local panels when the window regains focus', () => {
    setTab('right', { pluginId: 'sftp', locationId: 'u@h/x' })
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(300)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith('left')
  })

  it('leaves a panel alone while a file is being renamed inline', () => {
    setTab('left', { renamingEntryId: '/a/x' })
    dirChanged('/a')
    vi.advanceTimersByTime(300)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('DirWatcher', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-watch-'))
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const waitFor = async (cond: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20))
  }

  it('reports a change in a watched folder once per burst', async () => {
    const seen: string[] = []
    const w = new DirWatcher((d) => seen.push(d), 30)
    w.setWatched([dir])
    fs.writeFileSync(path.join(dir, 'a'), '1')
    fs.writeFileSync(path.join(dir, 'b'), '1')
    await waitFor(() => seen.length > 0)
    await new Promise((r) => setTimeout(r, 80))
    expect(seen).toEqual([dir])
    w.close()
  })

  it('stops reporting a folder that is no longer watched', async () => {
    const seen: string[] = []
    const w = new DirWatcher((d) => seen.push(d), 30)
    w.setWatched([dir])
    w.setWatched([])
    fs.writeFileSync(path.join(dir, 'a'), '1')
    await new Promise((r) => setTimeout(r, 120))
    expect(seen).toEqual([])
    w.close()
  })

  it('ignores folders that do not exist', () => {
    const w = new DirWatcher(() => {})
    expect(() => w.setWatched([path.join(dir, 'missing')])).not.toThrow()
    w.close()
  })
})
