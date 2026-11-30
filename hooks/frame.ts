// The pane as a list of blocks, a pure function of a snapshot. The JSX in
// view.tsx only paints them; tests measure them.
import type { AfterglowCall, AfterglowFilter, AfterglowMode, AfterglowSession, AfterglowView } from '../types'

import { isFenceOn, rulesText } from './fence'
import type { FenceRules } from './fence'
import { cachedPlan, cachedTree, INDENT, mapCells, recentFolders, spaceOut, treeSize, untouchedGlyph } from './map'
import type { MapLayout } from './map'
import type { Cells } from './raster'
import type { Loop } from './loop'
import { currentCall } from './session'
import { fileSummaries, timeline } from './timeline'
import type { TimelineEntry } from './timeline'
import {
  clip,
  end,
  fmtClock,
  fmtDur,
  fmtElapsed,
  fmtInt,
  fmtUsd,
  joinFit,
  lineWidth,
  middle,
  padL,
  padR,
  rule,
  seg,
  spread,
  width,
} from './text'
import type { Line } from './text'
import { GLYPH, MARK, PALETTES } from './tokens'
import type { Palette, Tone } from './tokens'

export type Usage = { ctx?: number; usd?: number; fiveHour?: number }

export type FrameInput = {
  session: AfterglowSession
  repo: readonly string[]
  fence: readonly string[]
  /** Claude going around in circles, or null. */
  loop?: Loop | null
  now: number
  columns: number
  rows: number
  placement: 'dock' | 'inline' | 'widget'
  isWorking: boolean
  mode: AfterglowMode
  usage: Usage
  model: string
  /** 0.4+: the whole fence; without it `fence` is read as allow rules. */
  rules?: FenceRules
  /** 0.4+: which view, the timeline's filter and search, the report's lines. */
  view?: AfterglowView
  filter?: AfterglowFilter
  query?: string
  report?: readonly string[]
  /** 0.4+: folders the map leaves out. */
  ignore?: readonly string[]
}

export type Key = { id: string; hotkey: string; label: string }

export type Block =
  | { kind: 'line'; line: Line }
  | { kind: 'header'; mark: string; isGlowing: boolean; dot: { g: string; tone: Tone; isPulsing: boolean }; after: Line; right: Line }
  | { kind: 'map'; layout: MapLayout; cells: Cells }
  | { kind: 'keys'; keys: Key[]; tail: Line }
  | { kind: 'input'; key: string; label: string; placeholder: string; value: string }

export type Shape = 'wide' | 'narrow' | 'compact'

export type Frame = { shape: Shape; columns: number; pal: Palette; blocks: Block[]; map: MapLayout | null }

/** Rows every full layout spends outside MAP and ACTIVITY. */
export const FIXED_ROWS = 8
export const MIN_ACTIVITY = 3
/** ACTIVITY keeps this many rows (when it has the calls) before the map grows richer. */
export const ACTIVITY_FLOOR = 6

/** The cells between the wordmark and the state dot. */
export const MARK_GAP = 2

export function shapeOf(i: Pick<FrameInput, 'placement' | 'rows' | 'columns'>): Shape {
  if (i.placement === 'inline' || i.placement === 'widget') return 'compact'
  if (i.rows < FIXED_ROWS + 1 + MIN_ACTIVITY) return 'compact'
  return i.columns >= 64 ? 'wide' : 'narrow'
}

const keyWidth = (k: Key) => width(k.hotkey) + 2 + width(k.label)

/** The width a block takes on screen. */
export function blockWidth(b: Block): number {
  switch (b.kind) {
    case 'line':
      return lineWidth(b.line)
    case 'header':
      return width(b.mark) + MARK_GAP + 1 + lineWidth(b.after) + lineWidth(b.right)
    case 'map':
      return b.layout.columns
    case 'input':
      return INDENT + width(b.label) + 1 + Math.max(width(b.placeholder), width(b.value))
    case 'keys':
      return b.keys.reduce((n, k) => n + keyWidth(k), 0) + (b.keys.length + (b.tail.length > 0 ? 1 : 0) - 1) * 3 + lineWidth(b.tail) + INDENT
  }
}

export function blockRows(b: Block): number {
  return b.kind === 'map' ? b.layout.rows : 1
}

const indent = (l: Line): Line => [seg(' '.repeat(INDENT), 'label'), ...l]

/** The inner width: one column of margin at each side. */
const innerOf = (columns: number) => Math.max(1, columns - INDENT * 2)

function header(i: FrameInput, inner: number): Block {
  const state = i.isWorking ? { g: GLYPH.working, word: 'WORKING', tone: 'accent' as const } : { g: GLYPH.idle, word: 'IDLE', tone: 'label' as const }
  const after: Line = [seg(` ${state.word}`, state.tone)]
  if (i.loop != null) after.push(seg(`  ${GLYPH.loop} loop ×${i.loop.count}`, 'loop', true), ...(i.loop.severity !== undefined && i.loop.severity !== 'info' ? [seg(` ${i.loop.severity.toUpperCase()}`, i.loop.severity === 'critical' ? 'block' : 'loop')] : []))
  const right: Line = [seg(fmtElapsed(i.now - i.session.startedAt), 'label')]
  // The right part gives way first: the clock goes before the state does.
  const room = inner + INDENT - width(MARK.text) - MARK_GAP - 1 - lineWidth(after)
  return {
    kind: 'header',
    mark: MARK.text,
    isGlowing: i.isWorking,
    dot: { g: state.g, tone: state.tone, isPulsing: i.isWorking },
    after,
    right: room >= lineWidth(right) + 1 ? [seg(' '.repeat(room - lineWidth(right)), 'label'), ...right] : [],
  }
}

/** The repo's biggest top-level folder, for the hint: a fence you could set here. */
export function exampleFolder(repo: readonly string[]): string | null {
  const counts = new Map<string, number>()
  for (const f of repo) {
    const slash = f.indexOf('/')
    if (slash <= 0 || f.startsWith('.')) continue
    const top = f.slice(0, slash)
    counts.set(top, (counts.get(top) ?? 0) + 1)
  }
  let best: string | null = null
  let most = 0
  for (const [top, n] of counts) if (n > most) [best, most] = [top, n]
  return best
}

/** The fence's rules: the full set when given, else the allow list. */
export const rulesFor = (i: Pick<FrameInput, 'fence' | 'rules'>): FenceRules => i.rules ?? { allow: [...i.fence], deny: [], strict: false }

function fenceLine(i: FrameInput, inner: number): Line {
  const head = seg('FENCE  ', 'label')
  const total = inner + INDENT
  const rules = rulesFor(i)
  if (!isFenceOn(rules)) {
    const folder = exampleFolder(i.repo)
    const hints = [
      ...(folder !== null ? [`No fence · /fence ${folder} or press f`] : []),
      'No fence · /fence or press f',
      'No fence · /fence or f',
      'No fence',
    ]
    const room = total - width(head.t)
    const hint = hints.find(h => width(h) <= room) ?? end(hints[hints.length - 1] ?? '', room)
    return [head, seg(hint, 'label')]
  }
  const blocked = i.session.totals?.blocked ?? i.session.activity.filter(r => r.isBlocked).length
  const right: Line = blocked > 0 ? [seg(`${GLYPH.blocked} ${fmtInt(blocked)} blocked`, 'block')] : []
  const room = total - width(head.t) - (right.length > 0 ? lineWidth(right) + 2 : 0)
  return spread([head, seg(middle(`${rulesText(rules)}${rules.strict ? ' · strict' : ''}`, room), 'text')], right, total)
}

/** One ACTIVITY row, exactly `inner` wide. */
export function activityLine(r: AfterglowCall, inner: number, shape: Shape, loop: Loop | null = null): Line {
  const isLooping = loop !== null && r.tool === loop.tool && r.target === loop.target
  const isWide = shape === 'wide'
  const clockW = isWide ? 8 : 5
  const toolW = isWide ? 7 : 6
  const durW = 7
  const gap = isWide ? 2 : 1
  const targetW = Math.max(1, inner - clockW - gap - toolW - 1 - 1 - durW)
  const dur: Line = r.isBlocked
    ? [seg(padL(`${GLYPH.blocked} fence`, durW), 'block')]
    : r.isError
      ? [seg(padL('error', durW), 'label')]
      : [seg(padL(fmtDur(r.ms), durW), r.ms === null ? 'text' : 'label')]
  return clip(
    [
      seg(fmtClock(r.at, isWide), 'label'),
      seg(' '.repeat(gap), 'label'),
      seg(padR(end(r.tool, toolW), toolW), 'label'),
      seg(' ', 'label'),
      seg(padR(middle(r.target, targetW), targetW), r.isBlocked ? 'block' : isLooping ? 'loop' : 'text'),
      seg(' ', 'label'),
      ...dur,
    ],
    inner,
  )
}

function legend(inner: number, step: 1 | 2): Line {
  const words = inner >= 40 ? ['untouched', 'read', 'edited', 'blocked'] : ['none', 'read', 'edit', 'blocked']
  const glyphs: [string, Tone][] = [
    [untouchedGlyph(step), 'quiet'],
    [GLYPH.read, 'label'],
    [GLYPH.edited, 'accent'],
    [GLYPH.blocked, 'block'],
  ]
  const out: Line = []
  glyphs.forEach(([g, tone], n) => {
    if (n > 0) out.push(seg('  ', 'label'))
    out.push(seg(g, tone), seg(` ${words[n] ?? ''}`, 'label'))
  })
  return clip(out, inner)
}

function sessionLine(i: FrameInput, inner: number): Line {
  const pair = (word: string, value: string, isValueFirst = false): Line =>
    isValueFirst ? [seg(value, 'text'), seg(` ${word}`, 'label')] : [seg(`${word} `, 'label'), seg(value, 'text')]
  const parts: Line[] = [pair('ctx', i.usage.ctx === undefined ? '—' : `${Math.round(i.usage.ctx)}%`)]
  // The cost is the engine's estimate, not the bill: hence the tilde.
  if (i.usage.usd !== undefined) parts.push([seg(`~${fmtUsd(i.usage.usd)}`, 'text')])
  parts.push(pair(i.session.calls === 1 ? 'call' : 'calls', fmtInt(i.session.calls), true))
  if (i.usage.fiveHour !== undefined) parts.push(pair('5h', `${Math.round(i.usage.fiveHour)}%`))
  return joinFit(parts, inner)
}

function hintLine(text: string, inner: number): Block {
  return { kind: 'line', line: indent([seg(end(text, inner), 'label')]) }
}

const blank = (): Block => ({ kind: 'line', line: [] })

const QUIET = 'Quiet so far · tool calls show up here'

export function frame(i: FrameInput): Frame {
  const pal = PALETTES[i.mode]
  const columns = Math.max(20, Math.floor(i.columns))
  const inner = innerOf(columns)
  const shape = shapeOf({ ...i, columns })
  const blocks: Block[] = [header(i, inner), { kind: 'line', line: fenceLine(i, inner) }]

  if (shape === 'compact') {
    const last = currentCall(i.session)
    blocks.push(last === undefined ? hintLine(QUIET, inner) : { kind: 'line', line: indent(activityLine(last, inner, 'narrow', i.loop ?? null)) })
    return { shape, columns, pal, blocks, map: null }
  }

  if (i.view === 'timeline') return { shape, columns, pal, blocks: [...blocks, ...timelineBlocks(i, inner, columns, shape)], map: null }
  if (i.view === 'report') return { shape, columns, pal, blocks: [...blocks, ...reportBlocks(i, inner, columns)], map: null }

  // The rows between the fixed lines: ACTIVITY gets what it has to show (up
  // to a floor), the map takes the richest form that fits the rest, and any
  // row still free stays with the map, never between ACTIVITY and SESSION.
  const room = Math.max(1 + MIN_ACTIVITY, Math.floor(i.rows) - FIXED_ROWS)
  const actWant = Math.max(1, i.session.activity.length)
  const actFloor = Math.max(1, Math.min(actWant, ACTIVITY_FLOOR, room - 1))
  blocks.push({ kind: 'line', line: rule('MAP', columns) })
  const tree = cachedTree(i.repo, i.session.files, i.ignore ?? [])
  let map: MapLayout | null = null
  let mapRows = 1
  if (treeSize(tree) === 0) {
    blocks.push(hintLine('Map is empty · files appear as Claude touches them', inner))
  } else {
    map = cachedPlan(tree, i.session.files, room - actFloor, columns, rulesFor(i).allow)
    // Rows ACTIVITY has no calls for go to the map as air between folders.
    mapRows = map.rows + spaceOut(map, room - map.rows - Math.min(actWant, room - map.rows))
    blocks.push({ kind: 'map', layout: map, cells: mapCells(map, i.session.files, i.now, pal, recentFolders(i.session.files, i.now)) })
  }
  blocks.push({ kind: 'line', line: indent(legend(inner, map?.step ?? 1)) })
  const activityRows = Math.max(1, Math.min(actWant, room - mapRows))
  for (let n = mapRows + activityRows; n < room; n++) blocks.push(blank())

  blocks.push({ kind: 'line', line: rule('ACTIVITY', columns) })
  const list = i.session.activity.slice(-activityRows)
  if (list.length === 0) blocks.push(hintLine(QUIET, inner))
  for (const r of list) blocks.push({ kind: 'line', line: indent(activityLine(r, inner, shape, i.loop ?? null)) })

  blocks.push({ kind: 'line', line: rule('SESSION', columns) })
  blocks.push({ kind: 'line', line: indent(sessionLine(i, inner)) })
  blocks.push({
    kind: 'keys',
    keys: [
      { id: 'fence', hotkey: 'f', label: isFenceOn(rulesFor(i)) ? 'unfence' : 'fence' },
      { id: 'mode', hotkey: 'm', label: 'mode' },
      { id: 'view', hotkey: 'v', label: 'timeline' },
    ],
    tail: [seg('esc', 'label')],
  })
  return { shape, columns, pal, blocks, map }
}

// The timeline view: every call in order, searched, filtered, repeats folded.

const STATUS_GLYPH = { ok: GLYPH.ok, error: GLYPH.fail, blocked: GLYPH.blocked, running: GLYPH.ellipsis } as const

/** One timeline entry, exactly `inner` wide or less. */
export function timelineLine(e: TimelineEntry, inner: number, shape: Shape): Line {
  const isWide = shape === 'wide'
  const clockW = isWide ? 8 : 5
  const toolW = isWide ? 7 : 6
  const rightW = 7
  const r = e.last
  const count = e.count > 1 ? ` ×${e.count}` : ''
  const targetW = Math.max(1, inner - clockW - 1 - 2 - toolW - 1 - width(count) - 1 - rightW)
  const note = e.status === 'error' && r.errText !== undefined ? ` · ${r.errText}` : r.files !== undefined && e.status === 'ok' && r.kind === 'bash' ? ` → ${r.files.join(', ')}` : ''
  const tone: Tone = e.status === 'blocked' ? 'block' : e.status === 'error' ? 'loop' : 'text'
  const right: Line =
    e.status === 'blocked' ? [seg(padL(`${GLYPH.blocked} fence`, rightW), 'block')] : e.status === 'error' ? [seg(padL('error', rightW), 'loop')] : [seg(padL(fmtDur(e.ms), rightW), e.ms === null ? 'text' : 'label')]
  return clip(
    [
      seg(fmtClock(r.at, isWide), 'label'),
      seg(' ', 'label'),
      seg(`${STATUS_GLYPH[e.status]} `, e.status === 'ok' ? 'label' : tone),
      seg(padR(end(r.tool, toolW), toolW), 'label'),
      seg(' ', 'label'),
      seg(padR(middle(`${r.target}${note}`, targetW), targetW), tone),
      seg(count, 'loop'),
      seg(' ', 'label'),
      ...right,
    ],
    inner,
  )
}

const FILTER_WORD: Record<AfterglowFilter, string> = { all: 'all', reads: 'reads', edits: 'edits', shell: 'shell', errors: 'errors', blocked: 'blocked' }

function timelineBlocks(i: FrameInput, inner: number, columns: number, shape: Shape): Block[] {
  const filter = i.filter ?? 'all'
  const query = i.query ?? ''
  const entries = timeline(i.session, filter, query)
  const shown = entries.reduce((n, e) => n + e.count, 0)
  const out: Block[] = []
  out.push({ kind: 'line', line: rule(`TIMELINE · ${FILTER_WORD[filter]} · ${fmtInt(shown)} ${shown === 1 ? 'call' : 'calls'}`, columns) })
  out.push({ kind: 'input', key: 'query', label: 'find', placeholder: 'a file name, e.g. Button.tsx', value: query })
  // Rows: header and fence, rule and search, rule and keys: 6 fixed; the rest are calls.
  let room = Math.max(1, Math.floor(i.rows) - 6)
  for (const f of fileSummaries(i.session.files, query, Math.min(2, Math.max(0, room - 2)))) {
    const parts = [`${f.reads} read`, `${f.edits} edit`, ...(f.blocks > 0 ? [`${f.blocks} refused`] : []), ...(f.created ? ['created'] : []), `last ${fmtClock(f.at, false)}`]
    out.push({ kind: 'line', line: indent(clip([seg(middle(f.file, Math.max(8, inner - 40)), 'text'), seg(`  ${parts.join(' · ')}`, 'label')], inner)) })
    room--
  }
  if (entries.length === 0) {
    const why = i.session.activity.length === 0 ? QUIET : query !== '' ? `Nothing matches "${end(query, 24)}" · clear the search or press c` : `No ${FILTER_WORD[filter]} calls yet · press c for another filter`
    out.push(hintLine(why, inner))
    room--
  }
  const list = entries.slice(-Math.max(0, room))
  for (const e of list) out.push({ kind: 'line', line: indent(timelineLine(e, inner, shape)) })
  for (let n = list.length; n < room; n++) out.push(blank())
  out.push({ kind: 'line', line: rule('', columns) })
  out.push({
    kind: 'keys',
    keys: [
      { id: 'filter', hotkey: 'c', label: `filter: ${FILTER_WORD[filter]}` },
      { id: 'view', hotkey: 'v', label: 'report' },
      // A narrow pane keeps `v`, which comes back round to the map.
      ...(inner >= 50 ? [{ id: 'map', hotkey: 'b', label: 'map' }] : []),
    ],
    tail: [seg('esc', 'label')],
  })
  return out
}

// The report view: the session report so far, as lines.

function reportBlocks(i: FrameInput, inner: number, columns: number): Block[] {
  const out: Block[] = []
  let room = Math.max(1, Math.floor(i.rows) - 2 - 2)
  const lines = (i.report ?? []).filter(l => !l.startsWith('# ') && !l.startsWith('_'))
  // Skip the blank after each heading; keep blanks between sections out of a small pane.
  const rows: Block[] = []
  for (const l of lines) {
    if (l.startsWith('## ')) rows.push({ kind: 'line', line: rule(l.slice(3).toUpperCase(), columns) })
    else if (l.trim() !== '') rows.push({ kind: 'line', line: indent([seg(end(l.replace(/^- /, ''), inner), l.startsWith('  ') ? 'label' : 'text')]) })
  }
  if (rows.length === 0) rows.push(hintLine('Nothing to report yet', inner))
  if (rows.length > room) {
    rows.length = Math.max(0, room - 1)
    rows.push(hintLine('… /afterglow report prints all of it', inner))
  }
  out.push(...rows)
  room -= rows.length
  for (let n = 0; n < room; n++) out.push(blank())
  out.push({ kind: 'line', line: rule('', columns) })
  out.push({
    kind: 'keys',
    keys: [
      { id: 'git', hotkey: 'g', label: 'git' },
      { id: 'view', hotkey: 'v', label: 'map' },
    ],
    tail: [seg('esc', 'label')],
  })
  return out
}

// The band above the prompt and the status line.

export function bandLine(i: Pick<FrameInput, 'session' | 'fence' | 'loop' | 'rules'>, columns: number): Line {
  const last = currentCall(i.session)
  const left: Line = [seg(`${GLYPH.working} WORKING`, 'accent', true)]
  // A loop outranks the fence: it is what to look at now.
  const fence: Line =
    i.loop != null
      ? [seg(`${GLYPH.loop} loop `, 'loop', true), seg(`${i.loop.tool} ×${i.loop.count}`, 'loop')]
      : !isFenceOn(rulesFor(i))
        ? [seg('fence off', 'label')]
        : [seg('fence ', 'label'), seg('✓ ', 'text'), seg(rulesText(rulesFor(i)), 'text')]
  const fenceW = lineWidth(fence) + 5
  if (last === undefined) return clip([...left, seg('  ·  ', 'line'), ...fence], columns)
  const room = columns - lineWidth(left) - 2 - width(last.tool) - 1 - fenceW
  // A narrow band keeps the path readable and lets the fence part go; a loop
  // stays, as it is the one thing the band must not lose.
  if (room < 18 && i.loop != null) return clip([...left, seg('  ', 'label'), ...fence, seg(' ', 'label'), seg(middle(last.target, Math.max(1, columns - lineWidth(left) - 3 - lineWidth(fence))), 'text')], columns)
  if (room < 18) return clip([...left, seg('  ', 'label'), seg(last.tool, 'label'), seg(' ', 'label'), seg(middle(last.target, Math.max(1, columns - lineWidth(left) - 3 - width(last.tool))), 'text')], columns)
  return clip([...left, seg('  ', 'label'), seg(last.tool, 'label'), seg(' ', 'label'), seg(middle(last.target, room), 'text'), seg('  ·  ', 'line'), ...fence], columns)
}

/** `claude-opus-5-5[1m]` → `Opus 5.5`; a name it does not know stays as given. */
export function prettyModel(model: string): string {
  const id = model.trim().replace(/^claude-/, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  const m = /^([a-z]+)-(\d+(?:-\d+)*)$/.exec(id)
  if (m === null) return model.trim()
  const [, family = '', version = ''] = m
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.replace(/-/g, '.')}`
}

/** The status line. Claude Code names the mod in front of it, so it does not. */
export function statusText(fence: readonly string[], model: string, ctx: number | undefined): string {
  const f = fence.length === 0 ? 'fence off' : `fence ${fence.join(' ')}`
  const m = [model === '' ? '' : prettyModel(model), ctx === undefined ? '' : `ctx ${Math.round(ctx)}%`].filter(s => s !== '').join(' · ')
  return [f, m].filter(s => s !== '').join(' │ ')
}
