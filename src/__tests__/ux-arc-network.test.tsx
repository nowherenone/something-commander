/**
 * UX walkthrough regressions, Network Connections:
 *  - Esc did nothing unless a text field had the focus
 *  - a mistyped port silently became 22
 *  - connection failures showed the raw IPC text
 */
import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NetworkConnections, parsePort, connectionError } from '../renderer/src/components/dialogs/NetworkConnections'
import { useOverlayStore } from '../renderer/src/stores/overlay-store'
import { isModalOpen } from '../renderer/src/hooks/useKeyboard'

const util = (): Record<string, ReturnType<typeof vi.fn>> => window.api.util as never
let onClose: ReturnType<typeof vi.fn>
let onConnected: ReturnType<typeof vi.fn>

beforeEach(() => {
  document.body.innerHTML = ''
  useOverlayStore.setState({ overlays: [] })
  onClose = vi.fn()
  onConnected = vi.fn()
  ;(window.api.plugins.readDirectory as ReturnType<typeof vi.fn>).mockResolvedValue({ entries: [], location: null } as never)
  ;(window.api.store.get as ReturnType<typeof vi.fn>).mockResolvedValue(undefined as never)
  util().sftpConnect = vi.fn().mockResolvedValue('conn1')
})

const open = async () => {
  render(<NetworkConnections onClose={onClose} onConnected={onConnected} />)
  await screen.findByText('No connections yet. Add one below.')
}
const field = (placeholder: string): HTMLInputElement => screen.getByPlaceholderText(placeholder) as HTMLInputElement
const fillSftp = (port: string): void => {
  fireEvent.click(screen.getByRole('button', { name: '+ SFTP' }))
  fireEvent.change(field('hostname or IP'), { target: { value: 'example.test' } })
  fireEvent.change(field('22'), { target: { value: port } })
  fireEvent.change(field('user'), { target: { value: 'me' } })
}

describe('parsePort', () => {
  it('accepts whole numbers 1–65535, empty means the default, everything else is rejected', () => {
    expect(parsePort('22')).toBe(22)
    expect(parsePort(' 2222 ')).toBe(2222)
    expect(parsePort('')).toBe(22)
    for (const bad of ['abc', '22x', '2 2', '-1', '0', '65536', '22.5', '1e3']) expect(parsePort(bad)).toBeNull()
  })
})

describe('connectionError', () => {
  it('never shows the IPC wrapper and names the server', () => {
    const raw = new Error("Error invoking remote method 'util:sftpConnect': Error: connect ECONNREFUSED 10.0.0.1:22")
    const text = connectionError(raw, 'example.test')
    expect(text).toBe('Could not connect (example.test): Connection refused — nothing is listening on that address and port.')
    expect(connectionError(new Error("Error invoking remote method 'x': Error: All configured authentication methods failed"), 'h'))
      .toMatch(/Sign-in failed/)
    expect(connectionError(new Error('getaddrinfo ENOTFOUND nope'), 'nope')).toMatch(/Not found/)
    expect(connectionError(new Error("Error invoking remote method 'x': Error: something odd"), '')).toBe('Could not connect: something odd')
  })
})

describe('<NetworkConnections>', () => {
  it('Esc closes it from anywhere; in the form it first goes back', async () => {
    await open()
    expect(isModalOpen()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '+ SFTP' }))
    act(() => useOverlayStore.getState().dismissTop())
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '+ SFTP' })).toBeTruthy()
    act(() => useOverlayStore.getState().dismissTop())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('refuses a port that is not a number instead of using 22', async () => {
    await open()
    fillSftp('abc')
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(util().sftpConnect).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/"abc" is not a port/)

    fireEvent.change(field('22'), { target: { value: '2222' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith('sftp', 'conn1::/'))
    expect(util().sftpConnect).toHaveBeenCalledWith('example.test', 2222, 'me', undefined)
  })

  it('shows a plain sentence when the connection fails', async () => {
    util().sftpConnect = vi.fn().mockRejectedValue(
      new Error("Error invoking remote method 'util:sftpConnect': Error: connect ECONNREFUSED 127.0.0.1:22")
    )
    await open()
    fillSftp('')
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/^Could not connect \(example\.test\): Connection refused/)
    expect(alert.textContent).not.toMatch(/remote method|Error:/)
    expect(onConnected).not.toHaveBeenCalled()
  })
})
