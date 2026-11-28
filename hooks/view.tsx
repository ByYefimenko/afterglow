// What the pane and the band draw. Pure functions of a snapshot.
import type { Elements } from 'claude-code'

import type { AfterglowCounters, AfterglowFeedRow, AfterglowMode, AfterglowSession } from '../types'

import { counterCells, counterLayout, counterLine } from './counters'
import { ellipsize, fmtClock, fmtCompact, fmtElapsed, fmtMs } from './model'
import type { Palette } from './palette'

/** The elements every surface has; a Raster where the terminal adds it. */
export type Kit = {
  Box: Elements['desktop']['Box']
  Text: Elements['desktop']['Text']
  Button: Elements['desktop']['Button']
  Raster?: Elements['terminal']['Raster']
}

export type View = {
  kit: Kit
  pal: Palette
  session: AfterglowSession
  shown: AfterglowCounters
  now: number
  columns: number
  rows: number
  isCompact: boolean
  isDemo: boolean
  isBandOn: boolean
  mode: AfterglowMode
}

export type Actions = {
  cycleMode(): Promise<void>
  toggleDemo(): Promise<void>
  toggleBand(): Promise<void>
}

export const LIVE_MS = 4000

export function isLive(s: AfterglowSession, now: number): boolean {
  return s.feed.some(r => r.ms === null) || now - s.lastAt < LIVE_MS
}

/** A section heading followed by a dotted rule to the edge. */
function Rule({ v, label }: { v: View; label: string }) {
  const { Box, Text } = v.kit
  const fill = Math.max(0, v.columns - label.length - 1)
  return (
    <Box>
      <Text color={v.pal.hex.mid} bold>{label}</Text>
      <Text color={v.pal.hex.faint}> {'·'.repeat(Math.max(0, fill - 1))}</Text>
    </Box>
  )
}

function Header({ v }: { v: View }) {
  const { Box, Text } = v.kit
  const live = isLive(v.session, v.now)
  const elapsed = fmtElapsed(v.now - v.session.startedAt)
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Box>
        <Text color={v.pal.hex.hot} bold>AFTERGLOW</Text>
        <Text color={live ? v.pal.hex.hot : v.pal.hex.dim}>{live ? '  ● live' : '  ○ idle'}</Text>
        {v.isDemo && <Text color={v.pal.hex.mid}>  ▣ demo</Text>}
      </Box>
      <Text color={v.pal.hex.dim}>{elapsed}</Text>
    </Box>
  )
}

export const FEED_COLS = { time: 9, tool: 12, dur: 8 }

/** One feed line, cut to `columns`: Time · Tool · Target · Duration. */
export function feedLine(r: AfterglowFeedRow, columns: number): { head: string; target: string; dur: string } {
  const tool = ellipsize(r.agent !== null ? `${r.tool}↳` : r.tool, FEED_COLS.tool - 1).padEnd(FEED_COLS.tool)
  const dur = fmtMs(r.ms).padStart(FEED_COLS.dur)
  const room = Math.max(4, columns - FEED_COLS.time - FEED_COLS.tool - FEED_COLS.dur - 1)
  return { head: `${fmtClock(r.at)} ${tool}`, target: ellipsize(r.target, room).padEnd(room), dur }
}

function Feed({ v, rows }: { v: View; rows: number }) {
  const { Box, Text } = v.kit
  const list = v.session.feed.slice(-Math.max(1, rows))
  const room = Math.max(4, v.columns - FEED_COLS.time - FEED_COLS.tool - FEED_COLS.dur - 1)
  return (
    <Box flexDirection="column">
      <Text color={v.pal.hex.faint}>
        {'TIME'.padEnd(FEED_COLS.time)}{'TOOL'.padEnd(FEED_COLS.tool)}{'TARGET'.padEnd(room)} {'DURATION'.padStart(FEED_COLS.dur - 1)}
      </Text>
      {list.length === 0 && <Text color={v.pal.hex.dim}>Waiting for the first tool call…</Text>}
      {list.map(r => {
        const line = feedLine(r, v.columns)
        const tone = r.isError ? v.pal.hex.err : r.ms === null ? v.pal.hex.hot : v.pal.hex.mid
        return (
          <Text>
            <Text color={v.pal.hex.dim}>{line.head}</Text>
            <Text color={tone}>{line.target}</Text>
            <Text color={r.ms === null ? v.pal.hex.hot : v.pal.hex.dim}> {line.dur}</Text>
          </Text>
        )
      })}
    </Box>
  )
}

export const COUNTERS_KEY = 'counters'

function Counters({ v }: { v: View }) {
  const { Box, Text, Raster } = v.kit
  if (Raster === undefined || v.isCompact) {
    return <Text color={v.pal.hex.hot}>{counterLine(v.shown)}</Text>
  }
  const layout = counterLayout(v.columns)
  const cells = counterCells(layout, v.shown, v.pal)
  return (
    <Box>
      <Raster key={COUNTERS_KEY} columns={layout.columns} rows={layout.rows} cells={cells.encode()} />
    </Box>
  )
}

function Footer({ v, act }: { v: View; act: Actions }) {
  const { Box, Text, Button } = v.kit
  return (
    <Box flexDirection="row" gap={2} flexWrap="wrap">
      <Button key="mode" plain hotkey="m" onPress={act.cycleMode}>
        <Text color={v.pal.hex.mid}>mode </Text>
        <Text color={v.pal.hex.hot}>{v.mode}</Text>
      </Button>
      <Button key="demo" plain hotkey="d" onPress={act.toggleDemo}>
        <Text color={v.pal.hex.mid}>demo </Text>
        <Text color={v.pal.hex.hot}>{v.isDemo ? 'on' : 'off'}</Text>
      </Button>
      <Button key="band" plain hotkey="b" onPress={act.toggleBand}>
        <Text color={v.pal.hex.mid}>band </Text>
        <Text color={v.pal.hex.hot}>{v.isBandOn ? 'on' : 'off'}</Text>
      </Button>
      <Text color={v.pal.hex.dim}>esc close</Text>
    </Box>
  )
}

/** How many feed rows fit beside everything else. */
export function feedRows(v: View): number {
  const counters = v.kit.Raster === undefined || v.isCompact ? 1 : counterLayout(v.columns).rows
  const fixed = 1 + 1 + counters + 1 + 1 + 1 + 1 + 1 + 1
  return Math.max(3, Math.min(40, v.rows - fixed))
}

export function Pane({ v, act }: { v: View; act: Actions }) {
  const { Box } = v.kit
  return (
    <Box flexDirection="column">
      {Header({ v })}
      <Box height={1} />
      {Counters({ v })}
      <Box height={1} />
      {Rule({ v, label: 'LIVE FEED' })}
      {Feed({ v, rows: feedRows(v) })}
      <Box height={1} />
      {Footer({ v, act })}
    </Box>
  )
}

/** The band above the prompt: ● live · N tools · N tok · p50. */
export function bandText(s: AfterglowSession, now: number, p50: number): { dot: string; text: string; isLive: boolean } {
  const live = isLive(s, now)
  const tok = s.counters.tokIn + s.counters.tokOut
  const parts = [
    `${s.counters.tools} tools`,
    `${fmtCompact(tok)} tok`,
    `p50 ${p50 > 0 ? fmtMs(p50) : '—'}`,
  ]
  return { dot: live ? '● live' : '○ idle', text: parts.join(' · '), isLive: live }
}
