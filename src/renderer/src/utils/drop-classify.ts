/**
 * Decide what a drop on a file list actually is.
 *
 * Local files are dragged with a native OS drag (so they can land in other
 * apps), which means a drop of our own rows arrives looking exactly like a
 * drop from an outside file manager: a `Files` payload. The drag store alone
 * can't be trusted to tell them apart — a native drag that ends outside the
 * window never reports back, so the store may still describe an old drag.
 * The dropped paths are the ground truth: the drop is ours only when it
 * carries the very same paths we started dragging.
 */
export type DropKind = 'internal' | 'external' | 'none'

function norm(p: string): string {
  return p.length > 1 ? p.replace(/[\\/]+$/, '') : p
}

export function classifyDrop(
  drag: { isDragging: boolean; draggedEntries: ReadonlyArray<{ id: string }> },
  /** Paths of the OS files in the drop; `null` when the drop carries no files. */
  droppedPaths: string[] | null
): DropKind {
  if (droppedPaths === null) return drag.isDragging ? 'internal' : 'none'
  if (!drag.isDragging) return 'external'
  // Paths unavailable (should not happen for real files) — trust the store.
  if (droppedPaths.length === 0) return 'internal'
  const ours = new Set(drag.draggedEntries.map((e) => norm(e.id)))
  if (droppedPaths.length !== ours.size) return 'external'
  // On Linux, while a Flatpak app runs, the drag carries document-portal
  // copies of our paths (/run/user/<uid>/doc/<id>/<name>): match those by name.
  const ourNames = new Set([...ours].map(baseName))
  const same = droppedPaths.every((p) => {
    const n = norm(p)
    if (ours.has(n)) return true
    const portal = PORTAL_PATH.exec(n)
    return !!portal && ourNames.has(portal[1])
  })
  return same ? 'internal' : 'external'
}

/**
 * The drop effect to show for a wanted operation. Electron's native drag
 * offers copy and link only, and Chromium cancels the drop — no `drop` event
 * at all — when the effect is one the source does not offer. What the drop
 * really does (move or copy) is decided when it lands, not by this value.
 */
export function allowedDropEffect(
  wanted: 'copy' | 'move',
  effectAllowed: DataTransfer['effectAllowed'] | undefined
): 'copy' | 'move' {
  if (wanted === 'copy') return 'copy'
  return effectAllowed === 'copy' || effectAllowed === 'copyLink' ? 'copy' : 'move'
}

const PORTAL_PATH = /^\/run\/user\/\d+\/doc\/[^/]+\/([^/]+)$/

function baseName(p: string): string {
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return cut < 0 ? p : p.slice(cut + 1)
}

/** Where a drop on a list row should land, or why it can't. */
export type RowDropTarget =
  | { ok: true; locationId: string; display: string }
  | { ok: false; reason: string }

function parentDisplay(display: string): string {
  const trimmed = display.length > 1 ? display.replace(/[\\/]+$/, '') : display
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0) return trimmed
  if (cut === 0) return trimmed[0]
  // Keep "C:\\" as a root rather than "C:".
  return /^[a-zA-Z]:$/.test(trimmed.slice(0, cut)) ? trimmed.slice(0, cut + 1) : trimmed.slice(0, cut)
}

/**
 * Resolve the folder a row stands for as a drop destination. The ".." row is
 * not a path: it means the tab's real parent folder (and is refused where
 * there is none — the drives page, an archive root). Files and drive-list
 * pseudo rows are not destinations at all.
 */
export function resolveRowDropTarget(
  entry: { id: string; name: string; isContainer: boolean },
  tab: { parentId: string | null; locationDisplay: string }
): RowDropTarget {
  if (entry.id === '__parent__') {
    if (!tab.parentId) return { ok: false, reason: 'Cannot drop here — there is no parent folder' }
    return { ok: true, locationId: tab.parentId, display: parentDisplay(tab.locationDisplay || tab.parentId) }
  }
  if (!entry.isContainer) return { ok: false, reason: 'Drop onto a folder' }
  const base = tab.locationDisplay || ''
  const sep = base.includes('\\') ? '\\' : '/'
  const display = base ? `${base.replace(/[\\/]+$/, '')}${sep}${entry.name}` : entry.name
  return { ok: true, locationId: entry.id, display }
}
