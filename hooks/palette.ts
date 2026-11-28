import type { AfterglowMode } from '../types'

/** Four intensities of one phosphor, as `0x00RRGGBB` and as `#rrggbb`. */
export type Palette = {
  mode: AfterglowMode
  hot: number
  mid: number
  dim: number
  faint: number
  err: number
  hex: { hot: string; mid: string; dim: string; faint: string; err: string }
}

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`

function make(mode: AfterglowMode, hot: number, mid: number, dim: number, faint: number, err: number): Palette {
  return {
    mode,
    hot,
    mid,
    dim,
    faint,
    err,
    hex: { hot: hex(hot), mid: hex(mid), dim: hex(dim), faint: hex(faint), err: hex(err) },
  }
}

export const PALETTES: Record<AfterglowMode, Palette> = {
  mono: make('mono', 0xf2f2f2, 0xa3a3a3, 0x5c5c5c, 0x333333, 0xff5f56),
  amber: make('amber', 0xffc24a, 0xc98a14, 0x6e4a08, 0x3a2804, 0xff6a3d),
  green: make('green', 0x7dffa0, 0x33c45e, 0x17672f, 0x0b3418, 0xff7a59),
}

export const MODES: readonly AfterglowMode[] = ['mono', 'amber', 'green']

export function nextMode(mode: AfterglowMode): AfterglowMode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length] ?? 'mono'
}
