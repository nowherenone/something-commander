import { create } from 'zustand'

export interface Bookmark {
  id: string
  name: string
  path: string
  pluginId: string
}

interface BookmarksState {
  bookmarks: Bookmark[]
  /** Returns false (and adds nothing) when that folder is already bookmarked. */
  addBookmark: (name: string, path: string, pluginId: string) => boolean
  removeBookmark: (id: string) => void
  reorderBookmarks: (fromIndex: number, toIndex: number) => void
}

let bmCounter = 0

function persist(bookmarks: Bookmark[]): void {
  window.api.store.set('bookmarks', bookmarks)
}

/** Same folder on the same plugin (trailing slashes ignored). */
function sameTarget(a: Pick<Bookmark, 'path' | 'pluginId'>, b: Pick<Bookmark, 'path' | 'pluginId'>): boolean {
  const norm = (p: string): string => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p)
  return (a.pluginId || 'local-filesystem') === (b.pluginId || 'local-filesystem') && norm(a.path) === norm(b.path)
}

/** Whether a folder already has a bookmark. */
export function isBookmarked(path: string, pluginId: string): boolean {
  return useBookmarksStore.getState().bookmarks.some((b) => sameTarget(b, { path, pluginId }))
}

/** Drop repeated bookmarks of one folder (the first one wins). */
function dedupe(list: Bookmark[]): Bookmark[] {
  const out: Bookmark[] = []
  for (const b of list) {
    if (!b || typeof b.path !== 'string' || !b.path) continue
    if (!out.some((o) => sameTarget(o, b))) out.push(b)
  }
  return out
}

export const useBookmarksStore = create<BookmarksState>((set, get) => ({
  bookmarks: [],

  addBookmark: (name, path, pluginId) => {
    // One bookmark per folder: a second one would be an identical row.
    if (!path || get().bookmarks.some((b) => sameTarget(b, { path, pluginId }))) return false
    set((s) => {
      const bookmark: Bookmark = { id: `bm-${++bmCounter}-${Date.now()}`, name, path, pluginId }
      const newBookmarks = [...s.bookmarks, bookmark]
      persist(newBookmarks)
      return { bookmarks: newBookmarks }
    })
    return true
  },

  removeBookmark: (id) => {
    set((s) => {
      const newBookmarks = s.bookmarks.filter((b) => b.id !== id)
      persist(newBookmarks)
      return { bookmarks: newBookmarks }
    })
  },

  reorderBookmarks: (fromIndex, toIndex) => {
    set((s) => {
      const newBookmarks = [...s.bookmarks]
      const [item] = newBookmarks.splice(fromIndex, 1)
      newBookmarks.splice(toIndex, 0, item)
      persist(newBookmarks)
      return { bookmarks: newBookmarks }
    })
  }
}))

/** Called once on app startup. Loads from disk; migrates localStorage data if no disk file yet. */
export async function loadBookmarks(): Promise<void> {
  const diskData = await window.api.store.get('bookmarks') as Bookmark[] | null
  if (diskData && Array.isArray(diskData) && diskData.length > 0) {
    useBookmarksStore.setState({ bookmarks: dedupe(diskData) })
    return
  }
  // One-time migration from localStorage
  try {
    const lsRaw = localStorage.getItem('flemanager-bookmarks')
    if (lsRaw) {
      const parsed = JSON.parse(lsRaw) as Bookmark[]
      if (Array.isArray(parsed) && parsed.length > 0) {
        useBookmarksStore.setState({ bookmarks: dedupe(parsed) })
        await window.api.store.set('bookmarks', parsed)
        localStorage.removeItem('flemanager-bookmarks')
      }
    }
  } catch { /* ignore */ }
}
