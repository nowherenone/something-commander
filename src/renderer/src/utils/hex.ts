/** Convert a hex-encoded string (each byte = 2 hex chars) into formatted hex dump lines. */
export function formatHexLines(hexString: string): string[] {
  const lines: string[] = []
  const bytesPerLine = 16
  for (let i = 0; i < hexString.length; i += bytesPerLine * 2) {
    const offset = (i / 2).toString(16).padStart(8, '0')
    const hexPart: string[] = []
    let asciiPart = ''
    for (let j = 0; j < bytesPerLine; j++) {
      const pos = i + j * 2
      if (pos < hexString.length) {
        const byte = hexString.slice(pos, pos + 2)
        hexPart.push(byte)
        const charCode = parseInt(byte, 16)
        asciiPart += charCode >= 32 && charCode <= 126 ? String.fromCharCode(charCode) : '.'
      } else {
        hexPart.push('  ')
        asciiPart += ' '
      }
    }
    lines.push(`${offset}  ${hexPart.join(' ')}  |${asciiPart}|`)
  }
  return lines
}

/**
 * Binary payloads reach the renderer over IPC as a Uint8Array (a main-process
 * Buffer is structured-cloned). Node's `Buffer` global does NOT exist here —
 * nodeIntegration is off and the bundle has no polyfill — so decoding must
 * use web APIs only.
 */
export type BinaryLike = ArrayBuffer | ArrayBufferView | ArrayLike<number> | { type: 'Buffer'; data: number[] }

function toBytes(data: BinaryLike | null | undefined): Uint8Array {
  if (!data) return new Uint8Array(0)
  if (data instanceof Uint8Array) return data
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  // JSON-serialized Buffer ({ type: 'Buffer', data: [...] })
  if ('data' in data && Array.isArray(data.data)) return Uint8Array.from(data.data)
  return Uint8Array.from(data as ArrayLike<number>)
}

const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

/** Lower-case hex string, two characters per byte (input for formatHexLines). */
export function bytesToHex(data: BinaryLike | null | undefined): string {
  const bytes = toBytes(data)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += HEX_TABLE[bytes[i]]
  return out
}

/** Decode bytes as UTF-8 text (invalid sequences become U+FFFD, like Buffer#toString). */
export function bytesToText(data: BinaryLike | null | undefined): string {
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(toBytes(data))
}
