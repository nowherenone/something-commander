/**
 * Address bar (UX report #1): Enter in the path edit must not also "press
 * Enter" on the file under the cursor, a bad path keeps the edit open with a
 * message, and what is typed is resolved against the panel — not the app's cwd.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, act, screen } from '@testing-library/react'
import React from 'react'
import { AddressBar } from '../renderer/src/components/panels/AddressBar'
import { resolveAddressInput, splitLocalPath } from '../renderer/src/utils/address-input'

const local = (locationId: string | null) => ({ pluginId: 'local-filesystem', locationId, home: '/home/me' })

describe('what a typed path means', () => {
  it('takes a relative path from the folder the panel shows', () => {
    expect(resolveAddressInput('alpha', local('/work/fx'))).toBe('/work/fx/alpha')
    expect(resolveAddressInput('alpha/inner/', local('/work/fx'))).toBe('/work/fx/alpha/inner')
    expect(resolveAddressInput('../other', local('/work/fx'))).toBe('/work/other')
    expect(resolveAddressInput('..', local('/work'))).toBe('/')
  })

  it('expands ~ to the home folder', () => {
    expect(resolveAddressInput('~', local('/work'))).toBe('/home/me')
    expect(resolveAddressInput('~/docs', local('/work'))).toBe('/home/me/docs')
  })

  it('keeps absolute paths, minus stray spaces and quotes', () => {
    expect(resolveAddressInput('  /usr/lib  ', local('/work'))).toBe('/usr/lib')
    expect(resolveAddressInput('"/usr/my dir"', local('/work'))).toBe('/usr/my dir')
    expect(resolveAddressInput('C:\\Users', local('C:\\'))).toBe('C:\\Users')
    expect(resolveAddressInput('docs', local('C:\\Users\\me'))).toBe('C:\\Users\\me\\docs')
  })

  it('has nothing to open for empty input or a relative path on the Filesystems page', () => {
    expect(resolveAddressInput('   ', local('/work'))).toBeNull()
    expect(resolveAddressInput('alpha', local(null))).toBeNull()
    expect(resolveAddressInput('/abs', local(null))).toBe('/abs')
  })

  it('leaves remote plugin paths alone', () => {
    expect(resolveAddressInput('bucket/key', { pluginId: 's3', locationId: 'x', home: '/home/me' })).toBe('bucket/key')
  })

  it('splits a file path into its folder and name', () => {
    expect(splitLocalPath('/a/b/c.txt')).toEqual({ dir: '/a/b', name: 'c.txt' })
    expect(splitLocalPath('/c.txt')).toEqual({ dir: '/', name: 'c.txt' })
    expect(splitLocalPath('C:\\x.txt')).toEqual({ dir: 'C:\\', name: 'x.txt' })
  })
})

describe('address bar edit', () => {
  let panelKeys: string[]
  const panelListener = (e: KeyboardEvent): void => {
    panelKeys.push(e.key)
  }

  beforeEach(() => {
    panelKeys = []
    // Stands in for useKeyboard's window listener (the file panels).
    window.addEventListener('keydown', panelListener)
  })
  afterEach(() => {
    window.removeEventListener('keydown', panelListener)
    cleanup()
  })

  function mount(onNavigate: (p: string) => Promise<string | null>): HTMLInputElement {
    render(
      <AddressBar
        panelId="left"
        location="/work/fx"
        segments={[{ label: '/', locationId: '/' }, { label: 'work', locationId: '/work' }, { label: 'fx', locationId: '/work/fx' }] as never}
        onNavigate={onNavigate}
        onSegmentClick={() => {}}
      />
    )
    act(() => {
      window.dispatchEvent(new CustomEvent('commander:focus-address-bar', { detail: { panelId: 'left' } }))
    })
    return screen.getByLabelText('Path') as HTMLInputElement
  }

  it('Enter never reaches the panels (it used to open the row under the cursor)', async () => {
    const onNavigate = vi.fn().mockResolvedValue('Path not found: /nonexistent/path')
    const input = mount(onNavigate)
    fireEvent.change(input, { target: { value: '/nonexistent/path' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(onNavigate).toHaveBeenCalledWith('/nonexistent/path')
    expect(panelKeys).not.toContain('Enter')
  })

  it('a path that cannot be opened keeps the edit open and says why', async () => {
    const input = mount(vi.fn().mockResolvedValue('Path not found: /nope'))
    fireEvent.change(input, { target: { value: '/nope' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    const still = screen.getByLabelText('Path') as HTMLInputElement
    expect(still.value).toBe('/nope')
    expect(still).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Path not found: /nope')
    // Typing again clears the complaint.
    fireEvent.change(still, { target: { value: '/nop' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a path that opens closes the edit', async () => {
    const input = mount(vi.fn().mockResolvedValue(null))
    fireEvent.change(input, { target: { value: '/work/other' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(screen.queryByLabelText('Path')).toBeNull()
  })

  it('Esc and clicking away abandon the edit without navigating', () => {
    const onNavigate = vi.fn().mockResolvedValue(null)
    let input = mount(onNavigate)
    fireEvent.change(input, { target: { value: '/somewhere' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('Path')).toBeNull()
    expect(panelKeys).not.toContain('Escape')
    cleanup()

    input = mount(onNavigate)
    fireEvent.change(input, { target: { value: '/somewhere' } })
    fireEvent.blur(input)
    expect(screen.queryByLabelText('Path')).toBeNull()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('Enter on the unchanged path just closes the edit', () => {
    const onNavigate = vi.fn()
    const input = mount(onNavigate)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Path')).toBeNull()
    expect(panelKeys).not.toContain('Enter')
  })
})
