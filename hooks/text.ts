// The text grid: a line is a list of colored segments whose widths are known
// exactly, so nothing ever runs past the body's columns.
import { GLYPH } from './tokens'
import type { Tone } from './tokens'

export type Seg = { t: string; tone: Tone; bold?: boolean }
export type Line = Seg[]

export const seg = (t: string, tone: Tone, bold?: boolean): Seg => (bold ? { t, tone, bold } : { t, tone })

/**
 * Cells a string takes. Everything afterglow draws is width-1 (ASCII, box
 * drawing, the dot glyphs); anything else is replaced before it gets here.
 */
export const width = (s: string) => [...s].length

export const lineWidth = (l: Line) => l.reduce((n, s) => n + width(s.t), 0)

/** Width-1 text only: control characters, wide and astral glyphs become `?`. */
export function clean(s: string): string {
  let out = ''
  for (const ch of s.replace(/\s+/g, ' ')) {
    const c = ch.codePointAt(0) ?? 0x3f
    const isWide = c > 0xffff || (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)
    out += c < 0x20 || (c >= 0x7f && c < 0xa0) || isWide ? '?' : ch
  }
  return out
}

/** Cuts the middle out of a long string: `src/compo…/Button.tsx`. */
export function middle(text: string, room: number): string {
  const s = [...clean(text).trim()]
  if (room <= 0) return ''
  if (s.length <= room) return s.join('')
  if (room === 1) return GLYPH.ellipsis
  const keep = room - 1
  const tail = Math.ceil(keep * 0.55)
  return `${s.slice(0, keep - tail).join('')}${GLYPH.ellipsis}${s.slice(s.length - tail).join('')}`
}

/** Cuts the end off: `npm run te…`. */
export function end(text: string, room: number): string {
  const s = [...clean(text).trim()]
  if (room <= 0) return ''
  if (s.length <= room) return s.join('')
  return `${s.slice(0, room - 1).join('')}${GLYPH.ellipsis}`
}

export const padR = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)))
export const padL = (s: string, n: number) => ' '.repeat(Math.max(0, n - width(s))) + s

/** Left and right parts on one line of exactly `columns`, spaces between. */
export function spread(left: Line, right: Line, columns: number): Line {
  const gap = columns - lineWidth(left) - lineWidth(right)
  if (gap < 1) return clip([...left, seg(' ', 'label'), ...right], columns)
  return [...left, seg(' '.repeat(gap), 'label'), ...right]
}

/** Cuts a line to `columns`, the last segment ending in an ellipsis. */
export function clip(l: Line, columns: number): Line {
  if (lineWidth(l) <= columns) return l
  const out: Line = []
  let left = columns
  for (const s of l) {
    const w = width(s.t)
    if (w <= left) {
      out.push(s)
      left -= w
      continue
    }
    if (left > 0) out.push({ ...s, t: end(s.t, left) })
    break
  }
  return out
}

/** `── MAP ──────` to the right edge. */
export function rule(label: string, columns: number): Line {
  if (label === '') return [seg(GLYPH.rule.repeat(Math.max(0, columns)), 'line')]
  const head = `${GLYPH.rule}${GLYPH.rule} `
  const fill = Math.max(0, columns - width(head) - width(label) - 1)
  return clip([seg(head, 'line'), seg(label, 'label', true), seg(` ${GLYPH.rule.repeat(fill)}`, 'line')], columns)
}

/** Joins parts with ` · ` while they fit, dropping the ones at the end that do not. */
export function joinFit(parts: Line[], columns: number, sep = ` ${GLYPH.sep} `): Line {
  const out: Line = []
  for (const p of parts) {
    const next = out.length === 0 ? p : [seg(sep, 'line'), ...p]
    if (lineWidth(out) + lineWidth(next) > columns) break
    out.push(...next)
  }
  return out
}

// Numbers and times.

export function fmtInt(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function fmtUsd(n: number): string {
  if (n >= 1000) return `$${fmtInt(n)}`
  return `$${n.toFixed(2)}`
}

/** `0.4s`, `3.1s`, `12s`, `1m05s`; an ellipsis while it runs. */
export function fmtDur(ms: number | null): string {
  if (ms === null) return GLYPH.ellipsis
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60000) return `${Math.round(ms / 1000)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

const p2 = (n: number) => String(n).padStart(2, '0')

export function fmtClock(at: number, withSeconds = true): string {
  const d = new Date(at)
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`
  return withSeconds ? `${hm}:${p2(d.getSeconds())}` : hm
}

export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}`
}
