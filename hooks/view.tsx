// Paints a Frame: one Text a line, one Raster for the map, Buttons for keys.
import type { Elements } from 'claude-code'

import { MARK_GAP } from './frame'
import type { Block, Frame } from './frame'
import { Cells } from './raster'
import type { Line } from './text'
import { hex, markColors, MOTION, mix } from './tokens'
import type { Palette } from './tokens'

/** The elements every surface has; a Raster where the terminal adds it. */
export type Kit = {
  Box: Elements['desktop']['Box']
  Text: Elements['desktop']['Text']
  Button: Elements['desktop']['Button']
  /** The search field; a surface without it shows the query as text. */
  Input?: Elements['desktop']['Input']
  Raster?: Elements['terminal']['Raster']
}

export const MAP_KEY = 'map'
export const PULSE_KEY = 'pulse'
export const MARK_KEY = 'mark'

export type Press = (id: string) => void
/** Typing in a field: its key and its whole text. */
export type Type = (key: string, text: string) => void

/** The WORKING dot's color at `now`: a slow breath between ink and line. */
export function pulseColor(now: number, pal: Palette): number {
  const t = (Math.sin((now / MOTION.pulseMs) * Math.PI * 2) + 1) / 2
  return mix(pal.rgb.quiet, pal.rgb.accent, 0.25 + 0.75 * t)
}

export function pulseCells(glyph: string, now: number, pal: Palette): Cells {
  const c = new Cells(1, 1)
  c.set(0, 0, glyph, pulseColor(now, pal))
  return c
}

/** The wordmark as one row of cells, for the Raster and its blits. */
export function markCells(mark: string, now: number, isGlowing: boolean, pal: Palette): Cells {
  const colors = markColors(now, isGlowing, pal.rgb.hot)
  const c = new Cells([...mark].length, 1)
  ;[...mark].forEach((ch, x) => c.set(x, 0, ch, colors[x] ?? pal.rgb.text))
  return c
}

function paintLine(kit: Kit, pal: Palette, line: Line) {
  const { Text } = kit
  if (line.length === 0) return <Text> </Text>
  return (
    <Text wrap="truncate">
      {line.map(s => (
        <Text color={pal.hex[s.tone]} bold={s.bold === true}>
          {s.t}
        </Text>
      ))}
    </Text>
  )
}

function paintBlock(kit: Kit, f: Frame, b: Block, now: number, press: Press, type: Type) {
  const { Box, Text, Button, Raster, Input } = kit
  const pal = f.pal
  switch (b.kind) {
    case 'line':
      return paintLine(kit, pal, b.line)
    case 'header': {
      const dot =
        b.dot.isPulsing && Raster !== undefined ? (
          <Raster key={PULSE_KEY} columns={1} rows={1} cells={pulseCells(b.dot.g, now, pal).encode()} />
        ) : (
          <Text color={pal.hex[b.dot.tone]}>{b.dot.g}</Text>
        )
      const n = [...b.mark].length
      const mark =
        Raster !== undefined ? (
          <Raster key={MARK_KEY} columns={n} rows={1} cells={markCells(b.mark, now, b.isGlowing, pal).encode()} />
        ) : (
          // Without a Raster the fade stands still: one Text a letter.
          <Text>
            {[...b.mark].map((ch, x) => (
              <Text color={hex(markColors(now, false, pal.rgb.hot)[x] ?? pal.rgb.text)}>{ch}</Text>
            ))}
          </Text>
        )
      return (
        <Box flexDirection="row">
          {mark}
          <Text>{' '.repeat(MARK_GAP)}</Text>
          {dot}
          {paintLine(kit, pal, [...b.after, ...b.right])}
        </Box>
      )
    }
    case 'map': {
      if (Raster !== undefined) {
        return <Raster key={MAP_KEY} columns={b.layout.columns} rows={b.layout.rows} cells={b.cells.encode()} />
      }
      // A surface without Raster gets the same glyphs as plain rows.
      const rows: string[] = []
      for (let y = 0; y < b.layout.rows; y++) rows.push(b.cells.row(y))
      return (
        <Box flexDirection="column">
          {rows.map(r => (
            <Text color={pal.hex.text}>{r}</Text>
          ))}
        </Box>
      )
    }
    case 'input':
      if (Input === undefined) return paintLine(kit, pal, [{ t: ` ${b.label}: ${b.value === '' ? b.placeholder : b.value}`, tone: 'label' }])
      return <Input key={b.key} label={` ${b.label}`} placeholder={b.placeholder} value={b.value} submitLabel="find" onInput={(text: string) => type(b.key, text)} onSubmit={(text: string) => type(b.key, text)} />
    case 'keys':
      return (
        <Box flexDirection="row">
          <Text> </Text>
          {b.keys.map((k, n) => (
            <Box flexDirection="row">
              {n > 0 && <Text color={pal.hex.line}> · </Text>}
              <Button key={k.id} plain hotkey={k.hotkey} onPress={() => press(k.id)}>
                <Text color={pal.hex.label}>{k.label}</Text>
              </Button>
            </Box>
          ))}
          {b.tail.length > 0 && <Text color={pal.hex.line}> · </Text>}
          {b.tail.length > 0 && paintLine(kit, pal, b.tail)}
        </Box>
      )
  }
}

export function Pane({ kit, f, now, press, type = () => {} }: { kit: Kit; f: Frame; now: number; press: Press; type?: Type }) {
  const { Box } = kit
  return <Box flexDirection="column">{f.blocks.map(b => paintBlock(kit, f, b, now, press, type))}</Box>
}

export function Band({ kit, pal, line }: { kit: Kit; pal: Palette; line: Line }) {
  return paintLine(kit, pal, line)
}
