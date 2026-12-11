import React, { useState, useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '../../stores/app-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useKeybindingsStore, chordKey } from '../../stores/keybindings-store'
import { chordFor, isLinuxDesktop, isListOnlyCommand } from '../../commands/catalog'
import {
  useUpdateStore,
  updateBadgeTitle,
  updateBadgeVisible
} from '../../stores/update-store'
import styles from '../../styles/menubar.module.css'
import { isModalOpen } from '../../hooks/useKeyboard'

declare const __APP_VERSION__: string

interface MenuAction {
  label: string
  /**
   * Key shown for commands on fixed, non-remappable keys (Enter, numpad).
   * Everything else shows its CURRENT binding, looked up when the menu draws.
   */
  hint?: string
  action: string
  separator?: boolean
}

interface MenuDef {
  label: string
  items: MenuAction[]
}

interface MenuBarProps {
  onAction: (action: string) => void
}

const MENUS: MenuDef[] = [
  {
    label: 'File',
    items: [
      { label: 'Open', hint: 'Enter', action: 'open' },
      { label: 'View', action: 'view' },
      { label: 'Edit', action: 'edit' },
      { label: '', action: '', separator: true },
      { label: 'Copy', action: 'copy' },
      { label: 'Move', action: 'move' },
      { label: 'Copy in Place', action: 'copyInPlace' },
      { label: 'New Folder', action: 'mkdir' },
      { label: 'New File', action: 'newFile' },
      { label: 'Rename', action: 'rename' },
      { label: 'Delete', action: 'delete' },
      { label: 'Delete Permanently', action: 'deletePermanent' },
      { label: '', action: '', separator: true },
      { label: 'Pack to ZIP', action: 'pack' },
      { label: 'Unpack ZIP', action: 'unpack' },
      { label: '', action: '', separator: true },
      { label: 'Quit', action: 'quit' }
    ]
  },
  {
    label: 'Mark',
    items: [
      { label: 'Select Group...', hint: 'Num +', action: 'selectGroup' },
      { label: 'Unselect Group...', hint: 'Num -', action: 'unselectGroup' },
      { label: '', action: '', separator: true },
      { label: 'Select All', action: 'selectAll' },
      { label: 'Unselect All', action: 'deselectAll' },
      { label: '', action: '', separator: true },
      { label: 'Invert Selection', action: 'invertSelection' },
      { label: 'Select All With Same Extension', hint: 'Alt Num +', action: 'selectSameExt' }
    ]
  },
  {
    label: 'View',
    items: [
      { label: 'Brief (File List)', action: 'viewBrief' },
      { label: 'Tree', action: 'viewTree' },
      { label: 'Info', action: 'viewInfo' },
      { label: 'Quick View', action: 'viewQuickview' },
      { label: '', action: '', separator: true },
      { label: 'Back', action: 'historyBack' },
      { label: 'Forward', action: 'historyForward' },
      { label: 'Quick Filter', action: 'quickFilter' },
      { label: 'Swap Panels', action: 'swapPanels' },
      { label: 'Other Panel = This Folder', action: 'matchPanels' },
      { label: '', action: '', separator: true },
      { label: 'Refresh', action: 'refresh' },
      { label: 'Toggle Hidden Files', action: 'toggleHidden' },
      { label: '', action: '', separator: true },
      { label: 'Command Line', action: 'toggleCommandLine' },
      { label: 'Function Key Bar', action: 'setBottomFnkeys' },
      { label: '', action: '', separator: true },
      { label: 'New Tab', action: 'newTab' },
      { label: 'Close Tab', action: 'closeTab' },
      { label: '', action: '', separator: true },
      { label: 'Drives & Bookmarks', action: 'driveMenu' }
    ]
  },
  {
    label: 'Tools',
    items: [
      { label: 'Command Palette', action: 'commandPalette' },
      { label: 'Search', action: 'search' },
      { label: 'Compare Directories', action: 'compare' },
      { label: 'Multi-Rename', action: 'multiRename' },
      { label: '', action: '', separator: true },
      { label: 'Network Connections...', action: 'networkConnections' },
      { label: '', action: '', separator: true },
      { label: 'Plugin Manager', action: 'pluginManager' },
      { label: '', action: '', separator: true },
      { label: 'Check for Updates...', action: 'checkForUpdates' },
      { label: '', action: '', separator: true },
      { label: 'Settings', action: 'settings' }
    ]
  }
]


/**
 * Alt pressed and released on its own — the Windows / Linux gesture that puts
 * the keyboard on the menu bar. Any other key (Alt+F7, Alt+Tab…), a mouse
 * press or the window losing focus while Alt is down cancels the gesture.
 */
export function createAltTapTracker(): {
  keyDown: (e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'repeat'>) => void
  keyUp: (e: Pick<KeyboardEvent, 'key'>) => boolean
  reset: () => void
} {
  let armed = false
  return {
    keyDown(e) {
      if (e.key === 'Alt') {
        if (!e.repeat) armed = !e.ctrlKey && !e.shiftKey && !e.metaKey
      } else {
        armed = false
      }
    },
    keyUp(e) {
      const tapped = armed && e.key === 'Alt'
      armed = false
      return tapped
    },
    reset() {
      armed = false
    }
  }
}

/**
 * Whether a lone Alt tap puts the keyboard on the menu bar. Windows only:
 * Linux desktops take Alt+F5, Alt+F7… for the window manager, so the app sees
 * just the Alt of those chords — and a menu that popped open every time
 * someone tried to pack a file. Alt+F / M / V / T still open the menus.
 */
export function altTapOpensMenu(linux: boolean = isLinuxDesktop()): boolean {
  return !linux
}

/** The menu an Alt+letter mnemonic opens (first letter of its label), or null. */
export function menuForMnemonic(key: string): string | null {
  if (key.length !== 1) return null
  const k = key.toLowerCase()
  return MENUS.find((m) => m.label[0].toLowerCase() === k)?.label ?? null
}

/** Labels of the main menus, in bar order. */
export const MENU_LABELS: readonly string[] = MENUS.map((m) => m.label)

function UpdateArrowIcon(): React.JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.5V10.5M8 2.5L5 5.5M8 2.5L11 5.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 12.5H13"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function MenuBar({ onAction }: MenuBarProps): React.JSX.Element {
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [versionMenuOpen, setVersionMenuOpen] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const menuButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const openMenuRef = useRef<string | null>(null)
  openMenuRef.current = openMenu

  const activePanel = useAppStore((s) => s.activePanel)
  const viewMode = useAppStore((s) => activePanel === 'left' ? s.leftViewMode : s.rightViewMode)
  const quickViewOn = useAppStore(
    (s) => s.leftViewMode === 'quickview' || s.rightViewMode === 'quickview'
  )
  const bindings = useKeybindingsStore((s) => s.bindings)
  /** The key to show beside a menu item: its current binding, else its fixed key. */
  const shortcutOf = useCallback(
    (item: MenuAction): string => chordFor(item.action, bindings) || item.hint || '',
    [bindings]
  )
  /** List commands are unavailable while the active panel shows no file list. */
  const isDisabled = useCallback(
    (action: string): boolean => viewMode !== 'brief' && isListOnlyCommand(action),
    [viewMode]
  )
  const { showHiddenFiles, showCommandLine, bottomBar } = useSettingsStore()

  const updatePhase = useUpdateStore((s) => s.phase)
  const availableVersion = useUpdateStore((s) => s.availableVersion)
  const downloadPercent = useUpdateStore((s) => s.downloadPercent)
  const lastError = useUpdateStore((s) => s.lastError)
  const installAndRestart = useUpdateStore((s) => s.installAndRestart)

  const showUpdateBadge = updateBadgeVisible(updatePhase)
  const badgeTitle = updateBadgeTitle({
    phase: updatePhase,
    availableVersion,
    downloadPercent,
    lastError
  })

  const getChecked = useCallback((action: string): boolean => {
    switch (action) {
      case 'viewBrief': return viewMode === 'brief'
      case 'viewTree': return viewMode === 'tree'
      case 'viewInfo': return viewMode === 'info'
      case 'viewQuickview': return quickViewOn
      case 'toggleHidden': return showHiddenFiles
      case 'toggleCommandLine': return showCommandLine
      case 'setBottomFnkeys': return bottomBar === 'fnkeys'
      default: return false
    }
  }, [viewMode, quickViewOn, showHiddenFiles, showCommandLine, bottomBar])

  const handleMenuClick = useCallback((label: string) => {
    setOpenMenu((prev) => (prev === label ? null : label))
  }, [])

  const handleAction = useCallback(
    (action: string, _ownerLabel?: string) => {
      setOpenMenu(null)
      setVersionMenuOpen(false)
      // The keyboard goes back to the file panels BEFORE the action runs.
      // Parking focus on the menubar button made the next ArrowDown/Enter
      // reopen the menu, killed typing, and a dialog opened by the action
      // gave focus back to that button when it closed.
      const focused = document.activeElement
      if (focused instanceof HTMLElement && barRef.current?.contains(focused)) focused.blur()
      if (isDisabled(action)) return
      onAction(action)
    },
    [onAction, isDisabled]
  )

  const handleUpdateClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      setOpenMenu(null)
      setVersionMenuOpen(false)
      void installAndRestart()
    },
    [installAndRestart]
  )

  // Close on click outside
  useEffect(() => {
    if (!openMenu && !versionMenuOpen) return
    const handler = (e: MouseEvent): void => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null)
        setVersionMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [openMenu, versionMenuOpen])

  /**
   * Keyboard model for open menus (capture phase, so panel hotkeys never see
   * these): arrows walk items, Left/Right hop between menus, Home/End jump,
   * Enter/Space activate natively, Tab dismisses, and Escape closes WITHOUT
   * letting the event fire the next layer beneath it (F-24). The version
   * dropdown gets the same treatment (F-06) — Left/Right hand off to the
   * first/last main menu instead of hopping.
   */
  useEffect(() => {
    if (!openMenu && !versionMenuOpen) return
    const isVersionMenu = !openMenu && versionMenuOpen
    const handler = (e: KeyboardEvent): void => {
      const consume = (): void => {
        e.preventDefault()
        e.stopPropagation()
      }

      if (e.key === 'Escape' || e.key === 'Tab') {
        consume()
        const owner = openMenu ?? 'version'
        setOpenMenu(null)
        setVersionMenuOpen(false)
        if (e.key === 'Escape') {
          // Esc hands the keyboard back to the file panels; leaving focus on
          // the menu button made the next arrow key reopen the menu.
          menuButtonRefs.current[owner]?.blur()
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        } else {
          menuButtonRefs.current[owner]?.focus()
        }
        return
      }
      if (!dropdownRef.current) return

      const items = Array.from(
        dropdownRef.current.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')
      )
      if (items.length === 0) return
      const currentIndex = items.findIndex((b) => b === document.activeElement)

      switch (e.key) {
        case 'ArrowDown':
          consume()
          items[(currentIndex + 1 + items.length) % items.length].focus()
          return
        case 'ArrowUp':
          consume()
          items[(currentIndex - 1 + items.length) % items.length].focus()
          return
        case 'Home':
          consume()
          items[0].focus()
          return
        case 'End':
          consume()
          items[items.length - 1].focus()
          return
        case 'ArrowRight':
        case 'ArrowLeft': {
          consume()
          const labels = MENUS.map((m) => m.label)
          if (isVersionMenu) {
            // From the version dropdown, hand off to the nearest main menu.
            const nextLabel = e.key === 'ArrowRight' ? labels[0] : labels[labels.length - 1]
            setOpenMenu(nextLabel)
            setVersionMenuOpen(false)
            menuButtonRefs.current[nextLabel]?.focus()
            return
          }
          const idx = labels.indexOf(openMenu!)
          const step = e.key === 'ArrowRight' ? 1 : -1
          const nextLabel = labels[(idx + step + labels.length) % labels.length]
          setOpenMenu(nextLabel)
          menuButtonRefs.current[nextLabel]?.focus()
          return
        }
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [openMenu, versionMenuOpen])

  // Opening a menu moves focus to its first item so arrows work right away
  // (APG menubar pattern; harmless for mouse users).
  useEffect(() => {
    if ((!openMenu && !versionMenuOpen) || !dropdownRef.current) return
    const raf = requestAnimationFrame(() => {
      dropdownRef.current
        ?.querySelector<HTMLButtonElement>('button[role="menuitem"]')
        ?.focus()
    })
    return () => cancelAnimationFrame(raf)
  }, [openMenu, versionMenuOpen])

  /**
   * Keyboard access to the bar (no mouse needed):
   *  - tap Alt alone (not on Linux, see altTapOpensMenu) → focus "File" (tap again, or Esc, gives the keyboard
   *    back to the panels); then ←/→ move, ↓ / Enter open;
   *  - Alt+F / M / V / T opens that menu directly, unless the chord is bound
   *    to a command.
   * Never while a dialog is open.
   */
  useEffect(() => {
    const alt = createAltTapTracker()
    const onKeyDown = (e: KeyboardEvent): void => {
      alt.keyDown(e)
      if (!e.altKey || e.ctrlKey || e.metaKey || e.key === 'Alt') return
      if (e.getModifierState?.('AltGraph')) return
      if (isModalOpen()) return
      const label = menuForMnemonic(chordKey(e))
      if (!label || useKeybindingsStore.getState().matchAction(e)) return
      e.preventDefault()
      e.stopPropagation()
      setVersionMenuOpen(false)
      setOpenMenu(label)
      menuButtonRefs.current[label]?.focus()
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (!alt.keyUp(e) || !altTapOpensMenu()) return
      e.preventDefault()
      if (isModalOpen()) return
      const bar = barRef.current
      const focused = document.activeElement
      const onBar = !!bar && focused instanceof HTMLElement && bar.contains(focused)
      if (onBar || openMenuRef.current) {
        setOpenMenu(null)
        setVersionMenuOpen(false)
        if (focused instanceof HTMLElement) focused.blur()
      } else {
        menuButtonRefs.current[MENU_LABELS[0]]?.focus()
      }
    }
    const reset = (): void => alt.reset()
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('mousedown', reset, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('mousedown', reset, true)
      window.removeEventListener('blur', reset)
    }
  }, [])

  // Top-level menubar buttons: arrows move between menus, ArrowDown opens.
  const handleBarButtonKey = useCallback(
    (e: React.KeyboardEvent, label: string) => {
      const buttons = MENUS.map((m) => menuButtonRefs.current[m.label]).filter(
        (b): b is HTMLButtonElement => !!b
      )
      const idx = buttons.findIndex((b) => b === document.activeElement)
      if (e.key === 'ArrowRight' && idx >= 0) {
        e.preventDefault()
        buttons[(idx + 1) % buttons.length].focus()
      } else if (e.key === 'ArrowLeft' && idx >= 0) {
        e.preventDefault()
        buttons[(idx - 1 + buttons.length) % buttons.length].focus()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setOpenMenu(label)
      } else if ((e.key === 'Escape' || e.key === 'Tab') && !openMenuRef.current) {
        // A focused bar button with no menu open: Esc / Tab give the keyboard
        // back to the panels instead of walking on through the toolbar.
        e.preventDefault()
        e.stopPropagation()
        ;(e.currentTarget as HTMLElement).blur()
      }
    },
    []
  )

  return (
    <div className={styles.menuBar} ref={barRef} role="menubar" aria-label="Main menu">
      {MENUS.map((menu) => (
        <div key={menu.label} style={{ position: 'relative' }}>
          <button
            ref={(el) => { menuButtonRefs.current[menu.label] = el }}
            className={`${styles.menuItem} ${openMenu === menu.label ? styles.menuItemActive : ''}`}
            onClick={() => handleMenuClick(menu.label)}
            onMouseEnter={() => openMenu && setOpenMenu(menu.label)}
            onKeyDown={(e) => handleBarButtonKey(e, menu.label)}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openMenu === menu.label}
            aria-keyshortcuts={`Alt+${menu.label[0]}`}
          >
            {menu.label}
          </button>
          {openMenu === menu.label && (
            <div className={styles.menuDropdown} role="menu" aria-label={menu.label} ref={dropdownRef}>
              {menu.items.map((item, i) =>
                item.separator ? (
                  <div key={i} className={styles.menuSep} role="separator" />
                ) : (
                  <button
                    key={item.action}
                    className={styles.menuAction}
                    role="menuitem"
                    aria-checked={getChecked(item.action)}
                    aria-disabled={isDisabled(item.action) || undefined}
                    style={isDisabled(item.action) ? { opacity: 0.45, cursor: 'default' } : undefined}
                    onClick={() => handleAction(item.action, menu.label)}
                  >
                    <span>{getChecked(item.action) ? '✓ ' : ''}{item.label}</span>
                    {shortcutOf(item) && (
                      <span className={styles.menuShortcut}>{shortcutOf(item)}</span>
                    )}
                  </button>
                )
              )}
            </div>
          )}
        </div>
      ))}
      <div className={styles.spacer} />

      <div className={styles.versionCluster}>
        {showUpdateBadge && (
          <button
            type="button"
            className={`${styles.updateBadge} ${
              updatePhase === 'ready'
                ? styles.updateBadgeReady
                : updatePhase === 'downloading'
                  ? styles.updateBadgeBusy
                  : updatePhase === 'error'
                    ? styles.updateBadgeError
                    : ''
            }`}
            onClick={handleUpdateClick}
            title={badgeTitle}
            aria-label={badgeTitle}
          >
            <UpdateArrowIcon />
            <span className={styles.updateBadgeLabel}>
              {updatePhase === 'downloading'
                ? `${downloadPercent}%`
                : updatePhase === 'ready'
                  ? 'Restart'
                  : 'Update'}
            </span>
          </button>
        )}

        <div style={{ position: 'relative' }}>
          <button
            ref={(el) => { menuButtonRefs.current['version'] = el }}
            className={`${styles.menuItem} ${versionMenuOpen ? styles.menuItemActive : ''}`}
            onClick={() => {
              setOpenMenu(null)
              setVersionMenuOpen(!versionMenuOpen)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setVersionMenuOpen(true)
              }
            }}
            title={showUpdateBadge ? badgeTitle : 'Version and updates'}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={versionMenuOpen}
          >
            v{__APP_VERSION__}
          </button>
          {versionMenuOpen && (
            <div className={styles.menuDropdown} style={{ right: 0, left: 'auto' }} role="menu" aria-label="Version" ref={dropdownRef}>
              {showUpdateBadge && (
                <>
                  <button
                    className={styles.menuAction}
                    role="menuitem"
                    onClick={() => {
                      setVersionMenuOpen(false)
                      void installAndRestart()
                    }}
                  >
                    <span>
                      {updatePhase === 'ready'
                        ? `Restart to install${availableVersion ? ` v${availableVersion}` : ''}`
                        : updatePhase === 'downloading'
                          ? `Downloading… ${downloadPercent}%`
                          : `Install update${availableVersion ? ` v${availableVersion}` : ''} & restart`}
                    </span>
                  </button>
                  <div className={styles.menuSep} role="separator" />
                </>
              )}
              <button
                className={styles.menuAction}
                role="menuitem"
                onClick={() => handleAction('checkForUpdates', 'version')}
              >
                <span>Check for Updates...</span>
              </button>
              <div className={styles.menuSep} role="separator" />
              <button
                className={styles.menuAction}
                role="menuitem"
                onClick={() => handleAction('about', 'version')}
              >
                <span>About</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
