// afterglow's design system: every color and glyph the mod draws comes from
// here. The background is always the terminal's own.
import type { AfterglowMode } from '../types'

/** What a piece of the drawing means; the palette maps each to a color. */
export type Tone =
  | 'text' // values and names: the same in every mode
  | 'label' // captions, times, tool names: readable, never dimColor
  | 'line' // rules
  | 'quiet' // untouched dots: visible, never loud
  | 'outside' // everything beyond the fence
  | 'accent' // meaning: edited, WORKING. The one tone a mode changes
  | 'loop' // amber: a loop
  | 'block' // red: a blocked call
  | 'hot' // the peak of a flash or the wordmark's glow

export type Palette = {
  mode: AfterglowMode
  /** `0x00RRGGBB`, for Raster cells. */
  rgb: Record<Tone, number>
  /** `#rrggbb`, for Text. */
  hex: Record<Tone, string>
}

const SHARED = {
  text: 0xe8e8e8,
  label: 0x9b9b9b,
  line: 0x3c3c3c,
  quiet: 0x5a5a5a,
  outside: 0x5a5a5a,
  loop: 0xf5a524,
  block: 0xff5f57,
}

/**
 * Modes change the accent and its flash, nothing else: names and values stay
 * #E8E8E8 and captions #9B9B9B in every mode.
 */
const INK: Record<AfterglowMode, { accent: number; hot: number }> = {
  mono: { accent: 0xffffff, hot: 0xffffff },
  amber: { accent: 0xffc46b, hot: 0xffe7c2 },
  green: { accent: 0x5fe08a, hot: 0xcfffe0 },
}

/** The wordmark fades letter by letter from bright to dark. */
export const MARK = { text: 'AFTERGLOW', from: 0xf2f2f2, to: 0x3c3c3c } as const

export const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`

function make(mode: AfterglowMode): Palette {
  const rgb: Record<Tone, number> = { ...SHARED, ...INK[mode] }
  const out = {} as Record<Tone, string>
  for (const k of Object.keys(rgb) as Tone[]) out[k] = hex(rgb[k])
  return { mode, rgb, hex: out }
}

export const PALETTES: Record<AfterglowMode, Palette> = {
  mono: make('mono'),
  amber: make('amber'),
  green: make('green'),
}

export const MODES: readonly AfterglowMode[] = ['mono', 'amber', 'green']

export function nextMode(mode: AfterglowMode): AfterglowMode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length] ?? 'mono'
}

/** A straight interpolation between two `0x00RRGGBB` colors, t in 0..1. */
export function mix(a: number, b: number, t: number): number {
  const k = Math.min(1, Math.max(0, t))
  const ch = (shift: number) => {
    const x = (a >> shift) & 0xff
    const y = (b >> shift) & 0xff
    return Math.round(x + (y - x) * k) << shift
  }
  return ch(16) | ch(8) | ch(0)
}

export const GLYPH = {
  untouched: '·',
  untouchedBig: '●',
  read: '○',
  edited: '●',
  blocked: '✕',
  working: '●',
  idle: '○',
  loop: '↻',
  recent: '›',
  ok: '✓',
  fail: '!',
  rule: '─',
  ellipsis: '…',
  sep: '·',
} as const

/** How long things move, and how often. */
export const MOTION = {
  /** A touched file glows and settles in this long. */
  flashMs: 3000,
  /** A blocked file flashes twice: lit for `blinkOnMs` of each `blinkMs`. */
  blinkMs: 500,
  blinkOnMs: 250,
  blinks: 2,
  /** The WORKING dot breathes once in this long. */
  pulseMs: 1600,
  /** Frame period: never more than 30 frames a second. */
  frameMs: 34,
  /** The wordmark's glow runs on every second frame: under 15 a second. */
  markEvery: 2,
  /** One sweep of the glow across the wordmark, then a rest. */
  glowMs: 2400,
  glowRestMs: 1200,
} as const

/**
 * The wordmark's letter colors at `now`: a fade from MARK.from to MARK.to,
 * and while Claude works a slow glow of the mode's hot tone that sweeps left
 * to right, then rests.
 */
export function markColors(now: number, isGlowing: boolean, hot: number): number[] {
  const n = MARK.text.length
  const base = [...MARK.text].map((_, i) => mix(MARK.from, MARK.to, n === 1 ? 0 : i / (n - 1)))
  if (!isGlowing) return base
  const reach = 2
  const t = (((now % (MOTION.glowMs + MOTION.glowRestMs)) + MOTION.glowMs + MOTION.glowRestMs) % (MOTION.glowMs + MOTION.glowRestMs)) / MOTION.glowMs
  if (t > 1) return base
  const at = -reach + t * (n - 1 + 2 * reach)
  return base.map((c, i) => mix(c, hot, 0.9 * Math.exp(-((i - at) ** 2) / 1.6)))
}
