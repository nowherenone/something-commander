/**
 * Chrome around the panels: menu bar, function key bar, dialogs, tab bar and
 * the drive menu (UX reports on focus after menu actions, stale shortcut
 * labels, tab close hit area, bookmarking the Filesystems page).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { MenuBar } from '../renderer/src/components/layout/MenuBar'
import { FunctionKeyBar, fnKeyLabel } from '../renderer/src/components/layout/FunctionKeyBar'
import { Modal, focusTargetAfterClose } from '../renderer/src/components/primitives/Modal'
import { TabBar } from '../renderer/src/components/panels/TabBar'
import { DriveBookmarkMenu } from '../renderer/src/components/panels/DriveBookmarkMenu'
import { useKeybindingsStore, DEFAULT_KEYBINDINGS } from '../renderer/src/stores/keybindings-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useBookmarksStore } from '../renderer/src/stores/bookmarks-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { registerCommand, _resetCommandRegistry } from '../renderer/src/commands/registry'

const SRC = join(__dirname, '..', 'renderer', 'src')

beforeEach(() => {
  useKeybindingsStore.setState({ bindings: [...DEFAULT_KEYBINDINGS] })
  useAppStore.setState({ activePanel: 'left', leftViewMode: 'brief', rightViewMode: 'brief' })
  useBookmarksStore.setState({ bookmarks: [] })
  useOverlayStore.getState().clear()
  _resetCommandRegistry()
})
afterEach(cleanup)

function openMenu(label: string): void {
  const button = screen.getAllByRole('menuitem').find((b) => b.textContent === label)!
  act(() => button.click())
}
const menuItem = (text: string): HTMLElement =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')).find((b) =>
    b.textContent?.includes(text)
  )!

describe('menu bar', () => {
  it('after a menu action the keyboard is back with the panels, not on the menu button', () => {
    const onAction = vi.fn()
    render(<MenuBar onAction={onAction} />)
    openMenu('View')
    const refresh = menuItem('Refresh')
    act(() => {
      refresh.focus()
      refresh.click()
    })
    expect(onAction).toHaveBeenCalledWith('refresh')
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('shows the CURRENT key binding beside an item', () => {
    render(<MenuBar onAction={() => {}} />)
    openMenu('File')
    expect(menuItem('Copy').textContent).toContain('F5')
    expect(menuItem('Quit').textContent).toContain('F10')
    act(() => {
      useKeybindingsStore.setState({
        bindings: DEFAULT_KEYBINDINGS.map((b) =>
          b.action === 'copy' ? { key: 'k', ctrl: true, action: 'copy' } : b
        )
      })
    })
    const copy = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')).find(
      (b) => b.textContent?.startsWith('Copy') && !b.textContent.includes('Place')
    )!
    expect(copy.textContent).toContain('Ctrl+K')
    expect(copy.textContent).not.toContain('F5')
  })

  it('"Open" names its key once', () => {
    render(<MenuBar onAction={() => {}} />)
    openMenu('File')
    const open = menuItem('Open')
    expect(open.textContent?.match(/Enter/g)).toHaveLength(1)
  })

  it('file-list commands are unavailable while the active panel shows no list', () => {
    const onAction = vi.fn()
    useAppStore.getState().setViewMode('left', 'info')
    render(<MenuBar onAction={onAction} />)
    openMenu('File')
    const del = menuItem('Delete')
    expect(del).toHaveAttribute('aria-disabled', 'true')
    act(() => del.click())
    expect(onAction).not.toHaveBeenCalled()
  })

  it('Quick View is ticked when either panel is the viewer', () => {
    useAppStore.getState().toggleQuickView()
    render(<MenuBar onAction={() => {}} />)
    openMenu('View')
    expect(menuItem('Quick View')).toHaveAttribute('aria-checked', 'true')
  })
})

describe('function key bar', () => {
  const noop = (): void => {}
  const bar = (over: Record<string, () => void> = {}): void => {
    render(
      <FunctionKeyBar
        onF1={noop} onF2={noop} onF3={noop} onF4={noop} onF5={noop}
        onF6={noop} onF7={noop} onF8={noop} onF9={noop} onF10={noop}
        {...over}
      />
    )
  }
  const key = (n: string): HTMLElement =>
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.startsWith(n))!

  it('labels each key with the command it runs now', () => {
    bar()
    expect(key('F5').textContent).toBe('F5Copy')
    expect(key('F10').textContent).toBe('F10Quit')
    act(() => {
      useKeybindingsStore.setState({
        bindings: DEFAULT_KEYBINDINGS.map((b) =>
          b.key === 'F5' && !b.alt && !b.shift && !b.ctrl ? { key: 'F5', action: 'refresh' } : b
        )
      })
    })
    expect(key('F5').textContent).toBe('F5Reread folder')
    expect(fnKeyLabel('F5', [{ key: 'F5', alt: true, action: 'pack' }])).toBe('')
  })

  it('clicking a key runs what the key runs', () => {
    const onF5 = vi.fn()
    const refresh = vi.fn()
    registerCommand('refresh', refresh)
    bar({ onF5 })
    act(() => key('F5').click())
    expect(onF5).toHaveBeenCalledTimes(1)
    act(() => {
      useKeybindingsStore.setState({
        bindings: DEFAULT_KEYBINDINGS.map((b) =>
          b.key === 'F5' && !b.alt && !b.shift && !b.ctrl ? { key: 'F5', action: 'refresh' } : b
        )
      })
    })
    act(() => key('F5').click())
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onF5).toHaveBeenCalledTimes(1)
  })

  it('does not delete from a list that is not on screen', () => {
    const onF8 = vi.fn()
    useAppStore.getState().setViewMode('left', 'tree')
    bar({ onF8 })
    act(() => key('F8').click())
    expect(onF8).not.toHaveBeenCalled()
  })
})

describe('dialogs', () => {
  it('closing a dialog opened from the menu does not hand focus to the menu button', () => {
    const menuButton = document.createElement('button')
    const menubar = document.createElement('div')
    menubar.setAttribute('role', 'menubar')
    menubar.appendChild(menuButton)
    document.body.appendChild(menubar)
    menuButton.focus()

    const { unmount } = render(
      <Modal onClose={() => {}} title="Settings">
        <input aria-label="field" autoFocus />
      </Modal>
    )
    expect(document.activeElement).toBe(screen.getByLabelText('field'))
    unmount()
    expect(document.activeElement).toBe(document.body)
    menubar.remove()
  })

  it('focus does return to a text field or a panel the user was working in', () => {
    const input = document.createElement('input')
    const panel = document.createElement('div')
    panel.setAttribute('data-panel', 'left')
    const row = document.createElement('div')
    row.tabIndex = 0
    panel.appendChild(row)
    const chrome = document.createElement('button')
    document.body.append(input, panel, chrome)
    expect(focusTargetAfterClose(input)).toBe(input)
    expect(focusTargetAfterClose(row)).toBe(row)
    expect(focusTargetAfterClose(chrome)).toBeNull()
    expect(focusTargetAfterClose(document.body)).toBeNull()
    input.remove(); panel.remove(); chrome.remove()
  })

  it('Tab stays inside the dialog even when the dialog swallows key events itself', () => {
    const swallow = (e: KeyboardEvent): void => e.stopPropagation()
    // A dialog-owned capture handler on document, like the ones that used to
    // let Tab walk out to the panels.
    document.addEventListener('keydown', swallow, true)
    const outside = document.createElement('button')
    outside.textContent = 'outside'
    document.body.appendChild(outside)
    try {
      render(
        <Modal onClose={() => {}} title="T">
          <button>one</button>
          <button>two</button>
        </Modal>
      )
      const one = screen.getByText('one')
      const two = screen.getByText('two')
      act(() => two.focus())
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      act(() => {
        two.dispatchEvent(tab)
      })
      expect(document.activeElement).toBe(one)
      expect(tab.defaultPrevented).toBe(true)

      // Focus pushed outside by other means is pulled back in.
      act(() => outside.focus())
      expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)
    } finally {
      document.removeEventListener('keydown', swallow, true)
      outside.remove()
    }
  })
})

describe('tab bar', () => {
  const tabs = Array.from({ length: 13 }, (_, i) => ({ id: `t${i}`, label: i === 0 ? 'fx' : `folder-${i}` }))

  it('keeps "+" outside the scrolling strip, so it stays reachable with many tabs', () => {
    render(<TabBar tabs={tabs} activeTabId="t12" onSelectTab={() => {}} onCloseTab={() => {}} onNewTab={() => {}} />)
    const strip = screen.getByRole('tablist')
    expect(strip.querySelectorAll('[role="tab"]')).toHaveLength(13)
    expect(strip.contains(screen.getByLabelText('New tab'))).toBe(false)
  })

  it('marks the active tab and names every tab in full on hover', () => {
    render(<TabBar tabs={tabs} activeTabId="t12" onSelectTab={() => {}} onCloseTab={() => {}} onNewTab={() => {}} />)
    const active = screen.getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true')
    expect(active).toHaveLength(1)
    expect(active[0]).toHaveAttribute('title', 'folder-12')
  })

  it('clicking a tab label switches to it; only the close button closes', () => {
    const onSelectTab = vi.fn()
    const onCloseTab = vi.fn()
    render(<TabBar tabs={tabs.slice(0, 2)} activeTabId="t1" onSelectTab={onSelectTab} onCloseTab={onCloseTab} onNewTab={() => {}} />)
    fireEvent.click(screen.getByText('fx'))
    expect(onSelectTab).toHaveBeenCalledWith('t0')
    expect(onCloseTab).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Close tab fx'))
    expect(onCloseTab).toHaveBeenCalledWith('t0')
  })

  it('an invisible close button cannot take a click, and never sits mid-tab', () => {
    const css = readFileSync(join(SRC, 'styles', 'tabs.module.css'), 'utf8')
    const close = /\.tabClose\s*\{([^}]*)\}/.exec(css)![1]
    expect(close).toMatch(/opacity:\s*0/)
    expect(close).toMatch(/pointer-events:\s*none/)
    expect(close).toMatch(/margin-left:\s*auto/)
    const min = Number(/\.tab\s*\{[^}]*min-width:\s*(\d+)px/.exec(css)![1])
    // 8px padding each side + 16px close button: the middle must be label.
    expect(min / 2).toBeLessThan(min - 8 - 16)
  })
})

describe('drive & bookmark menu', () => {
  const mount = (locationId: string | null, display: string): void => {
    render(
      <DriveBookmarkMenu
        currentLocation={display}
        currentLocationId={locationId}
        currentPluginId="local-filesystem"
        onNavigate={() => {}}
        onNavigatePlugin={() => {}}
        isOpen
        onToggle={() => {}}
      />
    )
  }

  it('cannot bookmark the Filesystems page', async () => {
    mount(null, 'Filesystems')
    const add = await screen.findByText('Open a folder to bookmark it')
    expect(add).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(add)
    expect(screen.queryByPlaceholderText('Bookmark name')).toBeNull()
    expect(useBookmarksStore.getState().bookmarks).toEqual([])
  })

  it('bookmarks the current folder once', async () => {
    mount('/w/alpha', '/w/alpha')
    fireEvent.click(await screen.findByText('+ Add current folder'))
    const name = screen.getByPlaceholderText('Bookmark name') as HTMLInputElement
    expect(name.value).toBe('alpha')
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(useBookmarksStore.getState().bookmarks.map((b) => b.path)).toEqual(['/w/alpha'])
    expect(await screen.findByText('Current folder is bookmarked')).toHaveAttribute('aria-disabled', 'true')
  })
})
