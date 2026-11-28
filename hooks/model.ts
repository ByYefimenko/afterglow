// Pure session bookkeeping: no `$`, so the tests drive it directly.
import type {
  AfterglowCounters,
  AfterglowFeedRow,
  AfterglowSession,
} from '../types'

export const FEED_CAP = 200
export const LATENCY_CAP = 256
export const MINUTES_CAP = 24 * 60
export const FILES_CAP = 20000

export const READS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'LS'])
export const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

export function emptyCounters(): AfterglowCounters {
  return { tokIn: 0, tokOut: 0, tokCache: 0, tools: 0, mcp: 0, files: 0, add: 0, del: 0 }
}

export function newSession(startedAt: number): AfterglowSession {
  return {
    startedAt,
    lastAt: 0,
    feed: [],
    counters: emptyCounters(),
    touched: [],
    seen: [],
    latency: {},
    agents: [],
    minutes: [],
  }
}

/** Appends to a bounded buffer in place, dropping the oldest. */
export function pushRing<T>(list: T[], item: T, cap: number): T[] {
  list.push(item)
  if (list.length > cap) list.splice(0, list.length - cap)
  return list
}

/** Linear-interpolated percentile of an unsorted sample; 0 for none. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  const a = sorted[lo] ?? 0
  const b = sorted[hi] ?? a
  return a + (b - a) * (rank - lo)
}

/** Lines added and removed going from `before` to `after`, common ends trimmed. */
export function lineDelta(before: string, after: string): { add: number; del: number } {
  const a = before === '' ? [] : before.split('\n')
  const b = after === '' ? [] : after.split('\n')
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++
  return { add: b.length - head - tail, del: a.length - head - tail }
}

export function shortTool(tool: string): string {
  if (!tool.startsWith('mcp__')) return tool
  const [, server = '', name = ''] = tool.split('__')
  return `${server}·${name}`
}

export function relPath(path: string, cwd: string): string {
  if (cwd !== '' && path.startsWith(cwd)) {
    const rest = path.slice(cwd.length).replace(/^\/+/, '')
    return rest === '' ? '.' : rest
  }
  return path
}

/** Cuts the middle out of a long string, keeping its head and tail. */
export function ellipsize(text: string, width: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (width <= 1) return one.slice(0, Math.max(0, width))
  if (one.length <= width) return one
  const keep = width - 1
  const head = Math.ceil(keep * 0.45)
  return `${one.slice(0, head)}…${one.slice(one.length - (keep - head))}`
}

type Loose = Record<string, unknown>
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** What a call is about, for the feed: a file, a pattern, a command. */
export function targetOf(tool: string, input: Loose, cwd: string): string {
  const file = str(input.file_path) ?? str(input.notebook_path)
  if (file !== undefined) return relPath(file, cwd)
  switch (tool) {
    case 'Bash':
      return `$ ${str(input.command) ?? ''}`
    case 'Grep': {
      const where = str(input.path)
      return `/${str(input.pattern) ?? ''}/${where ? ` ${relPath(where, cwd)}` : ''}`
    }
    case 'Glob':
      return str(input.pattern) ?? ''
    case 'WebFetch':
      return str(input.url) ?? ''
    case 'WebSearch':
      return str(input.query) ?? ''
    case 'Agent':
    case 'Task':
      return str(input.description) ?? str(input.subagent_type) ?? ''
    default: {
      const first = Object.values(input).find(v => typeof v === 'string')
      return typeof first === 'string' ? first : ''
    }
  }
}

/** The repo file a call reads or writes, if any. */
export function fileOf(input: Loose, cwd: string): string | undefined {
  const file = str(input.file_path) ?? str(input.notebook_path)
  return file === undefined ? undefined : relPath(file, cwd)
}

function addUnique(list: string[], item: string): boolean {
  if (list.includes(item)) return false
  pushRing(list, item, FILES_CAP)
  return true
}

export type CallStart = {
  id: string
  at: number
  tool: string
  input: Loose
  cwd: string
  agent: string | null
}

/** Records a call's start; returns the feed row. */
export function beginCall(s: AfterglowSession, c: CallStart): AfterglowFeedRow {
  const row: AfterglowFeedRow = {
    id: c.id,
    at: c.at,
    tool: shortTool(c.tool),
    target: targetOf(c.tool, c.input, c.cwd),
    ms: null,
    isError: false,
    agent: c.agent,
  }
  pushRing(s.feed, row, FEED_CAP)
  s.counters.tools++
  if (c.tool.startsWith('mcp__')) s.counters.mcp++
  s.lastAt = Math.max(s.lastAt, c.at)
  bumpMinute(s, c.at, 0, 1)
  return row
}

export type CallEnd = CallStart & { ms: number; isError: boolean }

/** Records a call's end: duration, latency sample, files and lines. */
export function endCall(s: AfterglowSession, c: CallEnd): void {
  const row = s.feed.find(r => r.id === c.id)
  if (row !== undefined) {
    row.ms = c.ms
    row.isError = c.isError
  }
  const key = shortTool(c.tool)
  const samples = (s.latency[key] ??= [])
  pushRing(samples, c.ms, LATENCY_CAP)
  s.lastAt = Math.max(s.lastAt, c.at + c.ms)
  if (c.isError) return

  const file = fileOf(c.input, c.cwd)
  if (file !== undefined && WRITES.has(c.tool)) {
    if (addUnique(s.touched, file)) s.counters.files = s.touched.length
    if (c.tool === 'Write') {
      s.counters.add += lineDelta('', str(c.input.content) ?? '').add
    } else if (c.tool === 'Edit') {
      const d = lineDelta(str(c.input.old_string) ?? '', str(c.input.new_string) ?? '')
      s.counters.add += d.add
      s.counters.del += d.del
    } else if (Array.isArray(c.input.edits)) {
      for (const one of c.input.edits as Loose[]) {
        const d = lineDelta(str(one.old_string) ?? '', str(one.new_string) ?? '')
        s.counters.add += d.add
        s.counters.del += d.del
      }
    }
  } else if (file !== undefined && READS.has(c.tool)) {
    addUnique(s.seen, file)
  }
}

export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** Adds one model response's usage, to the session and its agent. */
export function addUsage(s: AfterglowSession, u: Usage, at: number, agent: string | null): void {
  const fresh = u.input_tokens + u.cache_creation_input_tokens
  s.counters.tokIn += fresh
  s.counters.tokOut += u.output_tokens
  s.counters.tokCache += u.cache_read_input_tokens
  s.lastAt = Math.max(s.lastAt, at)
  bumpMinute(s, at, fresh + u.output_tokens, 0)
  if (agent !== null) {
    const a = s.agents.find(one => one.id === agent)
    if (a !== undefined) a.tokens += fresh + u.output_tokens
  }
}

export function minuteOf(at: number): number {
  return Math.floor(at / 60000) * 60000
}

function bumpMinute(s: AfterglowSession, at: number, tok: number, tools: number): void {
  const t = minuteOf(at)
  const last = s.minutes[s.minutes.length - 1]
  if (last !== undefined && last.t === t) {
    last.tok += tok
    last.tools += tools
  } else {
    pushRing(s.minutes, { t, tok, tools }, MINUTES_CAP)
  }
}

/** Numbers that count up towards their target, a share of the gap a frame. */
export function stepTowards(shown: number, target: number, share = 0.28): number {
  if (shown === target) return target
  const gap = target - shown
  const step = Math.sign(gap) * Math.max(1, Math.ceil(Math.abs(gap) * share))
  return Math.abs(step) >= Math.abs(gap) ? target : shown + step
}

export function fmtInt(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function fmtCompact(n: number): string {
  const v = Math.round(n)
  if (v < 10000) return fmtInt(v)
  if (v < 1e6) return `${(v / 1e3).toFixed(v < 1e5 ? 1 : 0)}k`
  if (v < 1e9) return `${(v / 1e6).toFixed(v < 1e7 ? 2 : 1)}M`
  return `${(v / 1e9).toFixed(2)}B`
}

export function fmtMs(ms: number | null): string {
  if (ms === null) return '···'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)}s`
  return `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s`
}

export function fmtClock(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`
}
