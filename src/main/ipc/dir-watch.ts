import * as fsSync from 'fs'

/**
 * Watches the folders the panels are showing and reports changes, so a list
 * never goes stale when something else (another app, a shell command, a
 * finished operation) touches the folder.
 */
export class DirWatcher {
  private watchers = new Map<string, fsSync.FSWatcher>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly notify: (dir: string) => void,
    private readonly debounceMs = 200
  ) {}

  /** Replace the watched set: new folders are watched, dropped ones released. */
  setWatched(dirs: string[]): void {
    const wanted = new Set(dirs)
    for (const dir of [...this.watchers.keys()]) {
      if (!wanted.has(dir)) this.release(dir)
    }
    for (const dir of wanted) {
      if (this.watchers.has(dir)) continue
      try {
        const watcher = fsSync.watch(dir, { persistent: false }, () => this.schedule(dir))
        // A watched folder can vanish (deleted, unmounted): report it once and
        // let go, the panel decides what to show.
        watcher.on('error', () => {
          this.release(dir)
          this.notify(dir)
        })
        this.watchers.set(dir, watcher)
      } catch {
        // Unreadable or missing folder: nothing to watch.
      }
    }
  }

  close(): void {
    for (const dir of [...this.watchers.keys()]) this.release(dir)
  }

  private schedule(dir: string): void {
    if (this.timers.has(dir)) return
    this.timers.set(
      dir,
      setTimeout(() => {
        this.timers.delete(dir)
        if (this.watchers.has(dir)) this.notify(dir)
      }, this.debounceMs)
    )
  }

  private release(dir: string): void {
    this.watchers.get(dir)?.close()
    this.watchers.delete(dir)
    const timer = this.timers.get(dir)
    if (timer) clearTimeout(timer)
    this.timers.delete(dir)
  }
}
