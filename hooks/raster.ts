// Raster cells: glyph, foreground, background per cell, packed for the
// engine as base64 of little-endian u32 triplets (RasterProps).

/** The terminal's own color (bit 24 alone). */
export const DEFAULT = 0x01000000

export class Cells {
  readonly words: Uint32Array
  constructor(
    readonly columns: number,
    readonly rows: number,
  ) {
    this.words = new Uint32Array(columns * rows * 3)
    for (let i = 0; i < columns * rows; i++) {
      this.words[i * 3] = 0x20
      this.words[i * 3 + 1] = DEFAULT
      this.words[i * 3 + 2] = DEFAULT
    }
  }

  set(x: number, y: number, glyph: string, fg: number, bg = DEFAULT): void {
    if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) return
    const c = glyph.codePointAt(0) ?? 0x20
    const i = (y * this.columns + x) * 3
    this.words[i] = c < 0x20 || c > 0xffff ? 0x3f : c
    this.words[i + 1] = fg
    this.words[i + 2] = bg
  }

  /** Writes `s` from (x, y), one cell a character, clipped at the edge. */
  text(x: number, y: number, s: string, fg: number): number {
    let i = 0
    for (const ch of s) this.set(x + i++, y, ch, fg)
    return x + i
  }

  /** The glyphs of one row, for tests. */
  row(y: number): string {
    let out = ''
    for (let x = 0; x < this.columns; x++) out += String.fromCodePoint(this.words[(y * this.columns + x) * 3] ?? 0x20)
    return out
  }

  encode(): string {
    return toBase64(new Uint8Array(this.words.buffer, this.words.byteOffset, this.words.byteLength))
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export function toBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!
  }
  const left = bytes.length - i
  if (left === 1) {
    const n = (bytes[i] ?? 0) << 16
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + '=='
  } else if (left === 2) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8)
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '='
  }
  return out
}
