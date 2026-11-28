// The counters strip: big dot-matrix numbers, packed into one Raster.
import type { AfterglowCounters } from '../types'

import { Cells, cellWidth, drawDots } from './dots'
import { fmtCompact, fmtInt } from './model'
import type { Palette } from './palette'

export type CounterLayout = { columns: number; perRow: number; colW: number; groups: number; rows: number }

const COUNT = 6
const GROUP_ROWS = 4 // two of dots, one label, one gap

export function counterLayout(columns: number): CounterLayout {
  const perRow = columns >= 84 ? 3 : columns >= 44 ? 2 : 1
  const colW = Math.floor(columns / perRow)
  const groups = Math.ceil(COUNT / perRow)
  return { columns, perRow, colW, groups, rows: groups * GROUP_ROWS - 1 }
}

type Item = { label: string; sub: string; parts: { text: string; tone: 'hot' | 'mid' }[] }

function fit(n: number, room: number): string {
  const full = fmtInt(n)
  return cellWidth(full) <= room ? full : fmtCompact(n)
}

export function counterItems(c: AfterglowCounters, room: number): Item[] {
  const lines = (() => {
    const add = `+${fit(c.add, room)}`
    const del = `-${fit(c.del, room)}`
    return cellWidth(`${add} ${del}`) <= room
      ? [{ text: add, tone: 'hot' as const }, { text: ` ${del}`, tone: 'mid' as const }]
      : [{ text: `+${fmtCompact(c.add)}`, tone: 'hot' as const }]
  })()
  return [
    { label: 'TOKENS IN', sub: `cache ${fmtCompact(c.tokCache)}`, parts: [{ text: fit(c.tokIn, room), tone: 'hot' }] },
    { label: 'TOKENS OUT', sub: '', parts: [{ text: fit(c.tokOut, room), tone: 'hot' }] },
    { label: 'TOOL CALLS', sub: '', parts: [{ text: fit(c.tools, room), tone: 'hot' }] },
    { label: 'MCP CALLS', sub: '', parts: [{ text: fit(c.mcp, room), tone: 'hot' }] },
    { label: 'FILES TOUCHED', sub: '', parts: [{ text: fit(c.files, room), tone: 'hot' }] },
    { label: 'LINES', sub: `−${fmtCompact(c.del)}`, parts: lines },
  ]
}

export function counterCells(layout: CounterLayout, c: AfterglowCounters, pal: Palette): Cells {
  const cells = new Cells(layout.columns, layout.rows)
  const room = layout.colW - 2
  counterItems(c, room).forEach((item, i) => {
    const gx = (i % layout.perRow) * layout.colW
    const gy = Math.floor(i / layout.perRow) * GROUP_ROWS
    let x = gx
    for (const part of item.parts) {
      drawDots(cells, x, gy, part.text, part.tone === 'hot' ? pal.hot : pal.mid)
      x += cellWidth(part.text)
    }
    cells.text(gx, gy + 2, item.label.slice(0, room), pal.dim)
    if (item.sub !== '' && item.label.length + 1 + item.sub.length <= room && item.parts.length === 1) {
      cells.text(gx + item.label.length + 1, gy + 2, item.sub, pal.faint)
    }
  })
  return cells
}

/** One line for compact and text-only seats. */
export function counterLine(c: AfterglowCounters): string {
  return [
    `${fmtCompact(c.tokIn)} in`,
    `${fmtCompact(c.tokOut)} out`,
    `${fmtInt(c.tools)} tools`,
    `${fmtInt(c.mcp)} mcp`,
    `${fmtInt(c.files)} files`,
    `+${fmtCompact(c.add)} −${fmtCompact(c.del)}`,
  ].join('  ·  ')
}
