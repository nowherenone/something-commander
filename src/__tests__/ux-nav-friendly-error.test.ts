import { describe, it, expect } from 'vitest'
import { friendlyError, stripErrorPrefixes } from '../renderer/src/utils/friendly-error'

describe('friendlyError: what an error toast says', () => {
  it('turns a raw IPC rejection into a plain sentence with the path', () => {
    const raw =
      "Error invoking remote method 'plugin:readDirectory': Error: ENOENT: no such file or directory, scandir '/tmp/gone'"
    expect(friendlyError(new Error(raw))).toBe('Not found: /tmp/gone')
  })

  it.each([
    ["Error: EACCES: permission denied, scandir '/root'", 'Permission denied: /root'],
    ["ENOTDIR: not a directory, scandir '/a/b.txt'", 'Not a folder: /a/b.txt'],
    ["EEXIST: file already exists, mkdir '/a/b'", 'Already exists: /a/b'],
    ["ENOTEMPTY: directory not empty, rmdir '/a/b'", 'Folder is not empty: /a/b'],
    ['connect ECONNREFUSED 10.0.0.1:22', 'Connection refused — the server is not reachable']
  ])('%s', (raw, expected) => {
    expect(friendlyError(raw)).toBe(expected)
  })

  it('never shows the IPC plumbing or an "Error:" prefix', () => {
    const out = friendlyError("Error invoking remote method 'x:y': Error: Disk is on fire")
    expect(out).toBe('Disk is on fire')
    expect(stripErrorPrefixes('TypeError: Error: boom')).toBe('boom')
  })

  it('copes with non-Error values', () => {
    expect(friendlyError({ message: 'Error: nope' })).toBe('nope')
    expect(friendlyError('')).toBe('Something went wrong')
    expect(friendlyError(undefined)).toBe('undefined')
  })
})
