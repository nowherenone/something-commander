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
  const same = droppedPaths.length === ours.size && droppedPaths.every((p) => ours.has(norm(p)))
  return same ? 'internal' : 'external'
}
