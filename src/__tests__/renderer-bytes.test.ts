/**
 * The renderer has no Node `Buffer` (nodeIntegration off, no bundler
 * polyfill): binary content arrives over IPC as a Uint8Array and must be
 * decoded with web APIs.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { bytesToHex, bytesToText, formatHexLines } from '../renderer/src/utils/hex'

describe('bytesToHex / bytesToText', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('work without a global Buffer', () => {
    vi.stubGlobal('Buffer', undefined)
    const bytes = new Uint8Array([0x00, 0x0f, 0x10, 0xff, 0x41])
    expect(bytesToHex(bytes)).toBe('000f10ff41')
    expect(bytesToText(new Uint8Array([0x68, 0x69, 0x20, 0xc3, 0xbc]))).toBe('hi ü')
  })

  it('agree with Buffer#toString for every byte value', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect(bytesToHex(all)).toBe(Buffer.from(all).toString('hex'))
    const text = 'plain ascii, ünïcödé, 日本語, emoji 🙂\nline 2'
    expect(bytesToText(new TextEncoder().encode(text))).toBe(text)
    // invalid UTF-8 becomes U+FFFD, same as Buffer
    const bad = new Uint8Array([0x61, 0xff, 0x62])
    expect(bytesToText(bad)).toBe(Buffer.from(bad).toString('utf-8'))
  })

  it('accept every shape a binary payload can take', () => {
    const src = new Uint8Array([1, 2, 254])
    expect(bytesToHex(src.buffer)).toBe('0102fe')
    expect(bytesToHex(new DataView(src.buffer, 1, 2))).toBe('02fe')
    expect(bytesToHex([1, 2, 254])).toBe('0102fe')
    expect(bytesToHex({ type: 'Buffer', data: [1, 2, 254] })).toBe('0102fe')
    expect(bytesToHex(Buffer.from(src))).toBe('0102fe')
    expect(bytesToHex(null)).toBe('')
    expect(bytesToText(undefined)).toBe('')
  })

  it('feeds formatHexLines', () => {
    const lines = formatHexLines(bytesToHex(new TextEncoder().encode('Hello, hex dump!!\n')))
    expect(lines[0]).toBe('00000000  48 65 6c 6c 6f 2c 20 68 65 78 20 64 75 6d 70 21  |Hello, hex dump!|')
    expect(lines).toHaveLength(2)
  })
})

describe('renderer sources do not use Node Buffer', () => {
  const root = path.resolve(__dirname, '../renderer/src')
  // The two views fixed here; components/dialogs/FileViewer.tsx (unused) still has one.
  it.each(['pages/ViewerPage.tsx', 'components/panels/QuickView.tsx'])('%s', (rel) => {
    const src = fs.readFileSync(path.join(root, rel), 'utf8')
    expect(src).not.toMatch(/\bBuffer\s*\.\s*(from|alloc|concat)\b/)
  })
})
