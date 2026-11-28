import React, { useState, useCallback, useEffect, useRef } from 'react'
import { isModalOpen } from '../../hooks/useKeyboard'
import type { Entry } from '@shared/types'
import { EntryIcon } from '../icons'
import styles from '../../styles/panels.module.css'

interface TreeNode {
  entry: Entry
  children: TreeNode[] | null // null = not loaded, [] = loaded but empty
  expanded: boolean
  depth: number
}

interface TreeViewProps {
  pluginId: string
  locationId: string | null
  onNavigate: (locationId: string) => void
}

export function TreeView({ pluginId, locationId, onNavigate }: TreeViewProps): React.JSX.Element {
  const [nodes, setNodes] = useState<TreeNode[]>([])
  const [loading, setLoading] = useState(false)
  const [cursor, setCursor] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)

  // Load root
  useEffect(() => {
    setLoading(true)
    window.api.plugins.readDirectory(pluginId, locationId).then((result) => {
      const treeNodes = result.entries
        .filter((e) => e.isContainer)
        .map((entry) => ({
          entry,
          children: null,
          expanded: false,
          depth: 0
        }))
      setNodes(treeNodes)
      setCursor(0)
      setLoading(false)
    })
  }, [pluginId, locationId])

  const toggleExpand = useCallback(async (node: TreeNode, path: number[]) => {
    if (node.expanded) {
      // Collapse
      setNodes((prev) => updateNodeAt(prev, path, { ...node, expanded: false }))
    } else {
      // Expand — load children if needed
      if (node.children === null) {
        const result = await window.api.plugins.readDirectory(pluginId, node.entry.id)
        const children = result.entries
          .filter((e) => e.isContainer)
          .map((entry) => ({
            entry,
            children: null,
            expanded: false,
            depth: node.depth + 1
          }))
        setNodes((prev) => updateNodeAt(prev, path, { ...node, expanded: true, children }))
      } else {
        setNodes((prev) => updateNodeAt(prev, path, { ...node, expanded: true }))
      }
    }
  }, [pluginId])

  const handleClick = useCallback((node: TreeNode) => {
    onNavigate(node.entry.id)
  }, [onNavigate])

  const flatList = flattenTree(nodes)
  const cursorIndex = Math.min(cursor, Math.max(0, flatList.length - 1))

  // Keyboard, while this panel is the active one: ↑/↓/Home/End/PgUp/PgDn
  // move the tree cursor, → expands (or steps into the first child), ←
  // collapses (or steps to the parent), Enter opens the folder. Operation
  // keys stay off in tree view (useKeyboard blocks them).
  const latest = useRef({ flatList, cursorIndex, toggleExpand, onNavigate })
  latest.current = { flatList, cursorIndex, toggleExpand, onNavigate }
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      const root = rootRef.current
      if (!root || root.closest('[data-panel]')?.getAttribute('data-active') !== 'true') return
      if (e.ctrlKey || e.altKey || e.metaKey || isModalOpen()) return
      const ae = document.activeElement
      if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement || ae instanceof HTMLSelectElement) return
      if (ae instanceof HTMLElement && ae.closest('[role="menubar"], [role="menu"]')) return
      const { flatList: list, cursorIndex: at, toggleExpand: toggle, onNavigate: open } = latest.current
      const next = treeKeyTarget(e.key, at, list.map(({ node }) => ({ depth: node.depth, expanded: node.expanded, hasChildren: node.children === null || node.children.length > 0 })), pageRows(root))
      if (!next) return
      e.preventDefault()
      e.stopPropagation()
      const item = list[at]
      if (next.kind === 'move') setCursor(next.index)
      else if (next.kind === 'toggle' && item) void toggle(item.node, item.path)
      else if (next.kind === 'open' && item) open(item.node.entry.id)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [])

  // Keep the cursor row on screen.
  useEffect(() => {
    rootRef.current
      ?.querySelector<HTMLElement>('[data-tree-cursor="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [cursorIndex, flatList.length])

  if (loading) {
    return <div className={styles.loading}>Loading tree...</div>
  }

  return (
    <div ref={rootRef} role="tree" style={{ flex: 1, overflow: 'auto', fontSize: 12 }}>
      {flatList.map(({ node, path }, i) => (
        <div
          key={node.entry.id}
          role="treeitem"
          aria-selected={i === cursorIndex}
          aria-expanded={node.children === null || node.children.length > 0 ? node.expanded : undefined}
          data-tree-cursor={i === cursorIndex}
          data-tree-name={node.entry.name}
          style={{
            display: 'flex',
            alignItems: 'center',
            height: 22,
            paddingLeft: 8 + node.depth * 16,
            cursor: 'pointer',
            color: i === cursorIndex ? 'var(--text-cursor)' : 'var(--text-primary)',
            background: i === cursorIndex ? 'var(--bg-cursor-row)' : undefined
          }}
          onClick={() => { setCursor(i); handleClick(node) }}
          onDoubleClick={() => toggleExpand(node, path)}
        >
          <span
            style={{ width: 16, textAlign: 'center', fontSize: 10, color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}
            onClick={(e) => { e.stopPropagation(); toggleExpand(node, path) }}
            role="button"
            aria-label={
              node.children === null || (node.children && node.children.length > 0)
                ? node.expanded ? `Collapse ${node.entry.name}` : `Expand ${node.entry.name}`
                : undefined
            }
            aria-expanded={
              node.children === null || (node.children && node.children.length > 0)
                ? node.expanded
                : undefined
            }
          >
            {node.children === null || (node.children && node.children.length > 0)
              ? (node.expanded ? '\u25BC' : '\u25B6')
              : '\u2022'}
          </span>
          <span
            style={{ marginRight: 4, fontSize: 13, color: 'var(--tint-folder)' }}
            aria-hidden="true"
          >
            <EntryIcon hint="folder" />
          </span>
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'pre',
              color: i === cursorIndex ? 'inherit' : 'color-mix(in srgb, var(--tint-folder) 55%, var(--text-primary))'
            }}
          >
            {node.entry.name}
          </span>
        </div>
      ))}
    </div>
  )
}

function flattenTree(nodes: TreeNode[]): Array<{ node: TreeNode; path: number[] }> {
  const result: Array<{ node: TreeNode; path: number[] }> = []
  function walk(list: TreeNode[], pathPrefix: number[]): void {
    list.forEach((node, i) => {
      const path = [...pathPrefix, i]
      result.push({ node, path })
      if (node.expanded && node.children) {
        walk(node.children, path)
      }
    })
  }
  walk(nodes, [])
  return result
}

function updateNodeAt(nodes: TreeNode[], path: number[], newNode: TreeNode): TreeNode[] {
  if (path.length === 0) return nodes
  const result = [...nodes]
  if (path.length === 1) {
    result[path[0]] = newNode
    return result
  }
  const [head, ...rest] = path
  const parent = { ...result[head] }
  parent.children = parent.children ? updateNodeAt(parent.children, rest, newNode) : null
  result[head] = parent
  return result
}

/** Rows one page of the tree moves (PgUp / PgDn). */
function pageRows(root: HTMLElement): number {
  const rows = Math.floor(root.clientHeight / 22)
  return rows > 1 ? rows - 1 : 10
}

export interface TreeRowInfo {
  depth: number
  expanded: boolean
  /** Not loaded yet, or has sub-folders. */
  hasChildren: boolean
}

export type TreeKeyAction =
  | { kind: 'move'; index: number }
  | { kind: 'toggle' }
  | { kind: 'open' }

/**
 * What a key does in the tree at cursor `at` (pure, for tests): null when
 * the tree does not own the key.
 */
export function treeKeyTarget(
  key: string,
  at: number,
  rows: readonly TreeRowInfo[],
  page = 10
): TreeKeyAction | null {
  const last = rows.length - 1
  if (last < 0) return null
  const move = (i: number): TreeKeyAction => ({ kind: 'move', index: Math.max(0, Math.min(last, i)) })
  const row = rows[at]
  switch (key) {
    case 'ArrowDown': return move(at + 1)
    case 'ArrowUp': return move(at - 1)
    case 'Home': return move(0)
    case 'End': return move(last)
    case 'PageDown': return move(at + page)
    case 'PageUp': return move(at - page)
    case 'Enter': return { kind: 'open' }
    case 'ArrowRight':
      if (!row?.hasChildren) return { kind: 'move', index: at }
      if (!row.expanded) return { kind: 'toggle' }
      return rows[at + 1] && rows[at + 1].depth > row.depth ? move(at + 1) : { kind: 'move', index: at }
    case 'ArrowLeft': {
      if (row?.expanded) return { kind: 'toggle' }
      for (let i = at - 1; i >= 0; i--) if (rows[i].depth < (row?.depth ?? 0)) return move(i)
      return { kind: 'move', index: at }
    }
    default:
      return null
  }
}
