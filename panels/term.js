// Terminal primitives for panels: ANSI-aware width, clipping and padding.
// Every glyph a panel draws (box lines, Braille, blocks) is one cell wide, so
// width is the count of code points outside escape sequences.

const ESC_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** @param {string} s */
export function strip(s) {
  return s.replace(ESC_RE, '')
}

/** @param {string} s */
export function width(s) {
  let n = 0
  for (const _ of strip(s)) n++
  return n
}

/**
 * Clips `s` to `w` visible cells and pads it with spaces to exactly `w`.
 * Escape sequences are kept; a reset closes the line so colour never leaks.
 * @param {string} s
 * @param {number} w
 */
export function fit(s, w) {
  if (w <= 0) return ''
  let out = ''
  let n = 0
  let i = 0
  ESC_RE.lastIndex = 0
  while (i < s.length && n < w) {
    ESC_RE.lastIndex = i
    const m = ESC_RE.exec(s)
    if (m !== null && m.index === i) {
      out += m[0]
      i += m[0].length
      continue
    }
    const cp = s.codePointAt(i) ?? 0
    const ch = String.fromCodePoint(cp)
    out += ch
    i += ch.length
    n++
  }
  // Keep trailing escapes (usually a reset) even when the text was clipped.
  for (const m of s.slice(i).matchAll(ESC_RE)) out += m[0]
  return out + ' '.repeat(w - n) + (out.includes('\x1b') ? '\x1b[0m' : '')
}

/**
 * Lays out a full frame: exactly `h` lines of exactly `w` cells.
 * @param {string[]} lines
 * @param {number} w
 * @param {number} h
 */
export function frame(lines, w, h) {
  const out = []
  for (let y = 0; y < h; y++) out.push(fit(lines[y] ?? '', w))
  return out
}

/** Left and right text on one line, the gap filled with spaces. */
/**
 * @param {string} left
 * @param {string} right
 * @param {number} w
 */
export function spread(left, right, w) {
  const gap = w - width(left) - width(right)
  if (gap < 1) return fit(left, w)
  return left + ' '.repeat(gap) + right
}

export const SEQ = {
  altOn: '\x1b[?1049h',
  altOff: '\x1b[?1049l',
  cursorHide: '\x1b[?25l',
  cursorShow: '\x1b[?25h',
  wrapOff: '\x1b[?7l',
  wrapOn: '\x1b[?7h',
  syncOn: '\x1b[?2026h',
  syncOff: '\x1b[?2026l',
  clear: '\x1b[2J',
  reset: '\x1b[0m',
  /** @param {number} row 1-based */
  at: row => `\x1b[${row};1H`,
}
