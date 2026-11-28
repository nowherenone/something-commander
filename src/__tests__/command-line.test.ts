import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { appendArg, parseCd, quoteArg, resolveCdTarget } from '../renderer/src/utils/command-line'
import {
  useCommandLineStore,
  insertIntoCommandLine
} from '../renderer/src/stores/command-line-store'
import { usePanelStore } from '../renderer/src/stores/panel-store'
import { useAppStore } from '../renderer/src/stores/app-store'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { useKeyboard } from '../renderer/src/hooks/useKeyboard'
import type { Entry } from '../shared/types/entry'

const file = (id: string, name: string): Entry => ({
  id,
  name,
  isContainer: false,
  size: 1,
  modifiedAt: 0,
  mimeType: '',
  iconHint: 'file',
  meta: {},
  attributes: { readonly: false, hidden: false, symlink: false }
})

describe('command line helpers', () => {
  it('quotes only what needs quoting', () => {
    expect(quoteArg('notes.txt', false)).toBe('notes.txt')
    expect(quoteArg('my notes.txt', false)).toBe(`'my notes.txt'`)
    expect(quoteArg(`it's.txt`, false)).toBe(`'it'\\''s.txt'`)
    expect(quoteArg('my notes.txt', true)).toBe('"my notes.txt"')
    expect(quoteArg('C:\\data\\f.txt', true)).toBe('C:\\data\\f.txt')
  })

  it('appends arguments space-separated with a trailing space', () => {
    expect(appendArg('', 'a.txt')).toBe('a.txt ')
    expect(appendArg('cat', 'a.txt')).toBe('cat a.txt ')
    expect(appendArg('cat ', 'a.txt')).toBe('cat a.txt ')
  })

  it('recognises plain cd and nothing else', () => {
    expect(parseCd('cd')).toBe('')
    expect(parseCd('cd ..')).toBe('..')
    expect(parseCd('  cd  "my dir" ')).toBe('my dir')
    expect(parseCd('cd my\\ dir')).toBe('my dir')
    expect(parseCd('cd /d D:\\work')).toBe('D:\\work')
    expect(parseCd('cd x && make')).toBeNull()
    expect(parseCd('cdrecord')).toBeNull()
    expect(parseCd('ls')).toBeNull()
  })

  it('resolves cd targets', () => {
    expect(resolveCdTarget('/home/u/work', '..', '/home/u')).toBe('/home/u')
    expect(resolveCdTarget('/home/u/work', 'src/./lib/../app', '/home/u')).toBe(
      '/home/u/work/src/app'
    )
    expect(resolveCdTarget('/home/u/work', '/etc', '/home/u')).toBe('/etc')
    expect(resolveCdTarget('/home/u/work', '', '/home/u')).toBe('/home/u')
    expect(resolveCdTarget('/home/u/work', '~/docs', '/home/u')).toBe('/home/u/docs')
    expect(resolveCdTarget('/', '..', '/home/u')).toBe('/')
    expect(resolveCdTarget('C:\\Users\\u', '..\\Public', 'C:\\Users\\u')).toBe('C:\\Users\\Public')
    expect(resolveCdTarget('C:\\Users\\u', 'D:\\data', 'C:\\Users\\u')).toBe('D:\\data')
  })
})

describe('typing in a file panel', () => {
  function seedPanel(): void {
    useAppStore.setState({ activePanel: 'left' })
    const s = usePanelStore.getState()
    const tab = s.getActiveTab('left')
    usePanelStore.setState({
      left: {
        ...s.left,
        tabs: s.left.tabs.map((t) =>
          t.id === tab.id
            ? {
                ...t,
                pluginId: 'local-filesystem',
                locationId: '/home/u',
                locationDisplay: '/home/u',
                entries: [
                  file('/home/u/a.txt', 'a.txt'),
                  file('/home/u/my notes.txt', 'my notes.txt')
                ],
                cursorIndex: 2 // row 0 is "..", so this is "my notes.txt"
              }
            : t
        )
      }
    })
  }

  const press = (init: KeyboardEventInit): KeyboardEvent => {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    window.dispatchEvent(ev)
    return ev
  }

  beforeEach(() => {
    useCommandLineStore.setState({ text: '', summoned: false, focusRequest: 0 })
    useOverlayStore.setState({ overlays: [] })
    document.body.innerHTML = ''
    seedPanel()
  })

  it('a printable key starts a command and summons the line', () => {
    renderHook(() => useKeyboard())
    const ev = press({ key: 'g' })
    press({ key: 'i' })
    expect(ev.defaultPrevented).toBe(true)
    expect(useCommandLineStore.getState()).toMatchObject({ text: 'gi', summoned: true })
    expect(useCommandLineStore.getState().focusRequest).toBeGreaterThan(0)
  })

  it('Ctrl+Enter inserts the cursor file name, Ctrl+Shift+Enter its path, Ctrl+P the directory', () => {
    renderHook(() => useKeyboard())
    press({ key: 'Enter', ctrlKey: true })
    expect(useCommandLineStore.getState().text).toBe(`'my notes.txt' `)
    press({ key: 'Enter', ctrlKey: true, shiftKey: true })
    expect(useCommandLineStore.getState().text).toBe(`'my notes.txt' '/home/u/my notes.txt' `)
    useCommandLineStore.setState({ text: 'ls' })
    press({ key: 'p', ctrlKey: true })
    expect(useCommandLineStore.getState().text).toBe('ls /home/u ')
  })

  it('does not steal shortcuts, Space, or keys meant for a dialog', () => {
    renderHook(() => useKeyboard())
    press({ key: 'a', ctrlKey: true }) // select all
    press({ key: ' ' }) // select
    press({ key: 'x', altKey: true })
    expect(useCommandLineStore.getState().text).toBe('')

    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)
    press({ key: 'g' })
    expect(useCommandLineStore.getState().text).toBe('')
  })

  it('insertIntoCommandLine reports when there is nothing under the cursor', () => {
    const s = usePanelStore.getState()
    const tab = s.getActiveTab('left')
    usePanelStore.setState({
      left: {
        ...s.left,
        tabs: s.left.tabs.map((t) => (t.id === tab.id ? { ...t, cursorIndex: 0 } : t))
      }
    })
    expect(insertIntoCommandLine('name')).toBe(false)
    expect(useCommandLineStore.getState().text).toBe('')
  })
})
