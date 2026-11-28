// Dot-matrix drawing: a 3x5 font, braille packing and Raster cell encoding.

export const DEFAULT = 0x01000000

/** A grid of terminal cells: glyph, foreground, background per cell. */
export class Cells {
  readonly words: Uint32Array
  constructor(
    readonly columns: number,
    readonly rows: number,
    fill = 0x20,
    fg = DEFAULT,
    bg = DEFAULT,
  ) {
    this.words = new Uint32Array(columns * rows * 3)
    for (let i = 0; i < columns * rows; i++) {
      this.words[i * 3] = fill
      this.words[i * 3 + 1] = fg
      this.words[i * 3 + 2] = bg
    }
  }

  set(x: number, y: number, glyph: number, fg: number, bg = DEFAULT): void {
    if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) return
    const i = (y * this.columns + x) * 3
    this.words[i] = glyph
    this.words[i + 1] = fg
    this.words[i + 2] = bg
  }

  text(x: number, y: number, s: string, fg: number): void {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      this.set(x + i, y, c < 0x20 || c > 0xffff ? 0x3f : c, fg)
    }
  }

  /** Standard padded base64 of the little-endian u32 triplets. */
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

// 3x5 glyphs, '#' a lit dot. Width 1 for punctuation.
const FONT: Record<string, string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  'k': ['#..', '#.#', '##.', '#.#', '#.#'],
  'M': ['#.#', '###', '###', '#.#', '#.#'],
  'B': ['##.', '#.#', '##.', '#.#', '##.'],
  's': ['...', '.##', '.#.', '..#', '##.'],
  'm': ['...', '##.', '###', '#.#', '#.#'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '-': ['...', '...', '###', '...', '...'],
  '−': ['...', '...', '###', '...', '...'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  ' ': ['..', '..', '..', '..', '..'],
  ',': ['.', '.', '.', '#', '#'],
  '.': ['.', '.', '.', '.', '#'],
  ':': ['.', '#', '.', '#', '.'],
}

/** Width in dots of a string in the font, one dot between glyphs. */
export function dotWidth(s: string): number {
  let w = 0
  for (const ch of s) w += ((FONT[ch] ?? FONT[' ']!)[0]!.length) + 1
  return Math.max(0, w - 1)
}

/** Width in braille cells (2 dots each). */
export function cellWidth(s: string): number {
  return Math.ceil(dotWidth(s) / 2)
}

const BRAILLE_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

/**
 * Writes `s` in the dot font as braille at cell (x, y), two rows tall:
 * dots 1..5 of the 8 a column of two braille cells holds, one blank row
 * above so the digits sit centred.
 */
export function drawDots(cells: Cells, x: number, y: number, s: string, fg: number, dimFg?: number): void {
  const w = dotWidth(s)
  const lit: boolean[][] = Array.from({ length: 8 }, () => new Array<boolean>(w + 2).fill(false))
  let cx = 0
  for (const ch of s) {
    const g = FONT[ch] ?? FONT[' ']!
    for (let r = 0; r < 5; r++) {
      const line = g[r]!
      for (let c = 0; c < line.length; c++) if (line[c] === '#') lit[r + 1]![cx + c] = true
    }
    cx += g[0]!.length + 1
  }
  const cols = Math.ceil(w / 2)
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < 2; row++) {
      let bits = 0
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          if (lit[row * 4 + dy]?.[col * 2 + dx]) bits |= BRAILLE_BITS[dy]![dx]!
        }
      }
      if (bits !== 0) cells.set(x + col, y + row, 0x2800 + bits, fg)
      else if (dimFg !== undefined) cells.set(x + col, y + row, 0x2800, dimFg)
    }
  }
}
