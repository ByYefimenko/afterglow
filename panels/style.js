// One look for every panel: monochrome phosphor, four intensities and an
// error tint. Mirrors hooks/palette.ts so the cockpit and the in-chat panel
// glow the same; the active mode follows Claude Code's theme (stage 2).

/** @typedef {'mono' | 'amber' | 'green'} Mode */
/** @typedef {{ hot: number, mid: number, dim: number, faint: number, err: number }} Tones */

/** @type {Record<Mode, Tones>} */
export const TONES = {
  mono: { hot: 0xf2f2f2, mid: 0xa3a3a3, dim: 0x5c5c5c, faint: 0x333333, err: 0xff5f56 },
  amber: { hot: 0xffc24a, mid: 0xc98a14, dim: 0x6e4a08, faint: 0x3a2804, err: 0xff6a3d },
  green: { hot: 0x7dffa0, mid: 0x33c45e, dim: 0x17672f, faint: 0x0b3418, err: 0xff7a59 },
}

/** @param {number} rgb */
const fg = rgb => `\x1b[38;2;${(rgb >> 16) & 255};${(rgb >> 8) & 255};${rgb & 255}m`

/**
 * Colour helpers for one mode. Each wraps text and resets after it.
 * @param {Mode} mode
 */
export function ink(mode) {
  const t = TONES[mode] ?? TONES.mono
  /** @param {number} rgb */
  const wrap = rgb => /** @param {string | number} s */ s => `${fg(rgb)}${s}\x1b[0m`
  return {
    hot: wrap(t.hot),
    mid: wrap(t.mid),
    dim: wrap(t.dim),
    faint: wrap(t.faint),
    err: wrap(t.err),
    bold: /** @param {string} s */ s => `\x1b[1m${s}\x1b[22m`,
  }
}

/** @typedef {ReturnType<typeof ink>} Ink */

/** A small caps label, the way every panel names a value. */
/** @param {string} s */
export const label = s => s.toUpperCase()

/** The cockpit's mark: an ember, not Claude's star. */
export const MARK = '◖'
