/** Helpers shared by the viewer (F3) and editor (F4) windows. */
import { parseEditorPath } from '../utils/editor-path'

/**
 * The path as a person reads it. Viewer/editor windows are opened with an
 * internal `pluginId|entryId`; neither the plugin prefix nor the `archive:` /
 * `::` id grammar belongs on screen.
 *   local-filesystem|/home/u/a.txt            → /home/u/a.txt
 *   archive|/t/x.zip::dir/a.txt               → /t/x.zip › dir/a.txt
 *   archive|archive:/t/x.zip::in.zip::a.txt   → /t/x.zip › in.zip › a.txt
 *   sftp|user@host:22::/srv/a.txt             → user@host:22 › /srv/a.txt
 */
export function displayFilePath(filePath: string): string {
  const { entryId } = parseEditorPath(filePath)
  const cleaned = (entryId || filePath).replace(/^(?:archive:)+/, '')
  return cleaned.split('::').filter((part) => part !== '').join(' › ')
}

/** Byte size for a status bar: always with a unit ("0 B", never a bare "0"). */
export function statusSize(bytes: number, format: (n: number) => string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  return format(bytes)
}

/**
 * Number of text lines the way editors count them: a final newline ends the
 * last line, it does not start an empty extra one. Empty text has 0 lines.
 */
export function countLines(lines: readonly string[]): number {
  if (lines.length === 0) return 0
  if (lines.length === 1 && lines[0] === '') return 0
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
}

export function lineCountLabel(count: number, approximate = false): string {
  return `${approximate ? '~' : ''}${count.toLocaleString()} ${count === 1 ? 'line' : 'lines'}`
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml'
}

/** MIME type when the name says "picture the viewer can show", else null. */
export function imageMimeType(fileName: string): string | null {
  const m = /\.([a-z0-9]+)$/i.exec(fileName)
  return m ? IMAGE_MIME[m[1].toLowerCase()] ?? null : null
}

/** Indexes of the lines containing `needle` (case-insensitive); [] for an empty needle. */
export function findMatchingLines(lines: readonly string[], needle: string): number[] {
  if (!needle) return []
  const lower = needle.toLowerCase()
  const out: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(lower)) out.push(i)
  }
  return out
}

/** One occurrence of a search term: logical line and offset in it. */
export interface TextMatch {
  line: number
  offset: number
}

/** Matches past this many are not listed (the count shows "+"). */
export const MATCH_LIMIT = 100_000

/** Every occurrence of `needle` (case-insensitive, not overlapping), in order. */
export function findMatches(lines: readonly string[], needle: string, limit = MATCH_LIMIT): TextMatch[] {
  if (!needle) return []
  const n = needle.toLowerCase()
  const out: TextMatch[] = []
  for (let l = 0; l < lines.length && out.length < limit; l++) {
    const hay = lines[l].toLowerCase()
    for (let i = hay.indexOf(n); i >= 0 && out.length < limit; i = hay.indexOf(n, i + n.length)) {
      out.push({ line: l, offset: i })
    }
  }
  return out
}

/**
 * Which match to show next. `from` is the line the view is at; `current` the
 * match shown now (-1 = none). Wraps around at either end.
 */
export function stepMatch(
  matches: readonly number[],
  current: number,
  direction: 1 | -1,
  fromLine = 0
): number {
  if (matches.length === 0) return -1
  if (current < 0 || current >= matches.length) {
    if (direction === 1) {
      const at = matches.findIndex((line) => line >= fromLine)
      return at >= 0 ? at : 0
    }
    for (let i = matches.length - 1; i >= 0; i--) if (matches[i] <= fromLine) return i
    return matches.length - 1
  }
  return (current + direction + matches.length) % matches.length
}

/** base64 → bytes with web APIs only (no Node Buffer in the renderer). */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * The raw bytes of a `readEntryContent` answer, whatever shape it came in:
 * bytes, a hex string (binary files) or decoded text (text files).
 */
export function entryContentBytes(res: { data: string | Uint8Array | ArrayLike<number>; isBinary: boolean }): Uint8Array {
  const data = res.data
  if (typeof data !== 'string') return data ? Uint8Array.from(data as ArrayLike<number>) : new Uint8Array(0)
  if (res.isBinary) {
    const out = new Uint8Array(data.length >> 1)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(data.substr(i * 2, 2), 16)
    return out
  }
  return new TextEncoder().encode(data)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode(...bytes.subarray(i, i + STEP))
  }
  return btoa(binary)
}
