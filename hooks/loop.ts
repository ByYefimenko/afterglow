// The loop signal: Claude going around in circles, read from ACTIVITY alone.
// Deterministic: fingerprints, thresholds and a time window, no model. Pure,
// so the tests drive it directly.
//
// What counts, per agent (the main loop and each subagent apart):
//   repeated-read     the same file read again with no edit of it between
//   repeated-edit     the same file edited again and again, no test passing
//   repeated-test     the same test command failing (the same way, or not)
//   repeated-error    the same error text from different calls
//   failing-command   the same shell command failing again and again
//   blocked-retry     calls the fence keeps refusing
//   cycle             a short sequence (A B A B A B) repeating, with failures in it
//   repeated-call     any other call (MCP, web) repeated with the same target
//
// The signal only warns. It never stops Claude; with `loopNudge` on, a
// CRITICAL loop adds a note to the tool result Claude reads, nothing more.
import type { AfterglowCall, AfterglowKind, AfterglowSession } from '../types'

export type LoopCategory = 'repeated-read' | 'repeated-edit' | 'repeated-test' | 'repeated-error' | 'failing-command' | 'blocked-retry' | 'cycle' | 'repeated-call'

export type Severity = 'info' | 'warning' | 'critical'

export const SEVERITY_RANK: Record<Severity, number> = { info: 1, warning: 2, critical: 3 }

export type Loop = {
  tool: string
  target: string
  /** How many times the repeat came back inside the window. */
  count: number
  /** Stable while the same loop goes on: its category and the call that tipped it. */
  key: string
  category: LoopCategory
  severity: Severity
  /** From the first repeat to the last, ms. */
  windowMs: number
  /** Repo files involved. */
  files: string[]
  /** One line on what repeats, for the band and the report. */
  detail: string
}

export type LoopConfig = {
  /** How many of the latest calls are looked at. */
  window: number
  /** Only calls this recent count. */
  windowMs: number
  /** A loop fades once its call is not among the latest few. */
  fresh: number
  /** Repeats for INFO; WARNING and CRITICAL come at the steps after. */
  read: [number, number, number]
  edit: [number, number, number]
  test: [number, number, number]
  error: [number, number, number]
  failing: [number, number, number]
  blocked: [number, number, number]
  cycle: [number, number, number]
  other: [number, number, number]
}

export const DEFAULT_LOOP: LoopConfig = {
  window: 20,
  windowMs: 10 * 60_000,
  fresh: 4,
  read: [3, 5, 8],
  edit: [5, 7, 10],
  test: [3, 4, 6],
  error: [3, 4, 6],
  failing: [3, 4, 6],
  blocked: [3, 4, 6],
  cycle: [3, 4, 5],
  other: [4, 6, 8],
}

/** The config for a sensitivity and window: `low` waits longer, `high` speaks sooner. */
export function loopConfig(sensitivity: unknown, windowMinutes: unknown): LoopConfig {
  const shift = sensitivity === 'low' ? 1 : sensitivity === 'high' ? -1 : 0
  const adj = (t: [number, number, number]): [number, number, number] => [Math.max(2, t[0] + shift), Math.max(3, t[1] + shift), Math.max(4, t[2] + shift)]
  const minutes = typeof windowMinutes === 'number' && Number.isFinite(windowMinutes) && windowMinutes > 0 ? Math.min(240, windowMinutes) : 10
  const d = DEFAULT_LOOP
  return {
    ...d,
    windowMs: minutes * 60_000,
    read: adj(d.read),
    edit: adj(d.edit),
    test: adj(d.test),
    error: adj(d.error),
    failing: adj(d.failing),
    blocked: adj(d.blocked),
    cycle: adj(d.cycle),
    other: adj(d.other),
  }
}

const severityOf = (count: number, t: [number, number, number]): Severity | null => (count >= t[2] ? 'critical' : count >= t[1] ? 'warning' : count >= t[0] ? 'info' : null)

const sig = (r: AfterglowCall) => `${r.tool}\u0000${r.target}`
const kindOf = (r: AfterglowCall): AfterglowKind => r.kind ?? (r.tool === 'Bash' ? 'bash' : r.tool === 'Read' ? 'read' : r.tool === 'Edit' || r.tool === 'Write' || r.tool === 'MultiEdit' || r.tool === 'NotebookEdit' ? 'edit' : r.tool === 'Grep' || r.tool === 'Glob' || r.tool === 'LS' ? 'search' : 'other')
const isEditKind = (k: AfterglowKind) => k === 'edit' || k === 'write'
const isShell = (k: AfterglowKind) => k === 'bash' || k === 'test'

type Found = Omit<Loop, 'key' | 'windowMs'> & { group: AfterglowCall[]; threshold: number }

/** The strongest loop in the latest calls, or null. */
export function loopOf(s: AfterglowSession, cfg: LoopConfig = DEFAULT_LOOP): Loop | null {
  const byAgent = new Map<string, AfterglowCall[]>()
  for (const r of s.activity) {
    if (r.target === '' || r.ms === null) continue
    const k = r.agent ?? ''
    const list = byAgent.get(k)
    if (list === undefined) byAgent.set(k, [r])
    else list.push(r)
  }
  let best: Loop | null = null
  for (const all of byAgent.values()) {
    const loop = loopIn(all, cfg)
    if (loop === null) continue
    if (best === null || SEVERITY_RANK[loop.severity] > SEVERITY_RANK[best.severity] || (loop.severity === best.severity && loop.count > best.count)) best = loop
  }
  return best
}

function loopIn(all: AfterglowCall[], cfg: LoopConfig): Loop | null {
  const last = all[all.length - 1]
  if (last === undefined) return null
  const since = last.at - cfg.windowMs
  const rows = all.slice(-cfg.window).filter(r => r.at >= since)
  const fresh = rows.slice(-cfg.fresh)
  const freshSigs = new Set(fresh.map(sig))
  const found: Found[] = []

  // Same tool + target: reads, edits, shell commands, other calls.
  const groups = new Map<string, AfterglowCall[]>()
  for (const r of rows) {
    const k = sig(r)
    if (!freshSigs.has(k)) continue
    const g = groups.get(k)
    if (g === undefined) groups.set(k, [r])
    else g.push(r)
  }
  for (const g of groups.values()) {
    const first = g[0]
    if (first === undefined) continue
    const kind = kindOf(first)
    if (g.every(r => r.isBlocked)) {
      add(found, 'blocked-retry', g, cfg.blocked, `refused by the fence ${g.length} times`)
      continue
    }
    const live = g.filter(r => !r.isBlocked)
    if (kind === 'read' || kind === 'search') {
      // A read after an edit of the same file is honest work: count from the last edit.
      const file = first.file
      const lastEdit = file === null ? -1 : rows.findLastIndex(r => r.file === file && isEditKind(kindOf(r)) && !r.isError && !r.isBlocked)
      const after = lastEdit < 0 ? live : live.filter(r => rows.indexOf(r) > lastEdit)
      add(found, 'repeated-read', after, cfg.read, `read ${after.length} times with no change to it between`)
    } else if (isEditKind(kind)) {
      // Edits are progress while a test passes among them.
      const from = rows.indexOf(live[0] ?? first)
      const passed = rows.some((r, n) => n > from && kindOf(r) === 'test' && !r.isError && !r.isBlocked)
      if (!passed) add(found, 'repeated-edit', live, cfg.edit, `edited ${live.length} times with no passing test between`)
    } else if (isShell(kind)) {
      const failed = live.filter(r => r.isError)
      if (kind === 'test') {
        if (failed.length > 0) {
          const same = failed.filter(r => r.err !== undefined && r.err === failed[failed.length - 1]?.err)
          if (same.length >= 2 && same.length === failed.length) add(found, 'repeated-test', failed, cfg.test, `failing the same way ${failed.length} times`)
          else add(found, 'repeated-test', failed, cfg.test, `failing ${failed.length} times`)
        } else {
          // Passing runs with nothing edited between them.
          const from = rows.indexOf(live[0] ?? first)
          const edited = rows.some((r, n) => n > from && isEditKind(kindOf(r)) && !r.isError)
          if (!edited) add(found, 'repeated-test', live, [cfg.test[0] + 2, cfg.test[1] + 3, cfg.test[2] + 4], `run ${live.length} times with nothing changed between`)
        }
      } else if (failed.length > 0) add(found, 'failing-command', failed, cfg.failing, `failing ${failed.length} times`)
      else add(found, 'repeated-call', live, [cfg.other[0] + 1, cfg.other[1] + 1, cfg.other[2] + 1], `run ${live.length} times`)
    } else add(found, 'repeated-call', live, cfg.other, `called ${live.length} times`)
  }

  // The same error text from different calls.
  const errs = new Map<string, AfterglowCall[]>()
  for (const r of rows) {
    if (r.err === undefined) continue
    const g = errs.get(r.err)
    if (g === undefined) errs.set(r.err, [r])
    else g.push(r)
  }
  for (const g of errs.values()) {
    const tail = g[g.length - 1]
    if (tail === undefined || !fresh.includes(tail)) continue
    if (new Set(g.map(sig)).size < 2) continue // one call's own repeats are counted above
    add(found, 'repeated-error', g, cfg.error, `the same error ${g.length} times: ${tail.errText ?? ''}`.trim())
  }

  const cycle = cycleOf(rows)
  if (cycle !== null) add(found, 'cycle', cycle.rows, cfg.cycle, `${cycle.unit.map(r => r.tool).join(' → ')} repeating ${cycle.times} times`, cycle.times)

  let best: Found | null = null
  for (const f of found) if (best === null || SEVERITY_RANK[f.severity] > SEVERITY_RANK[best.severity] || (f.severity === best.severity && f.count > best.count)) best = f
  if (best === null) return null
  const first = best.group[0]
  const tipping = best.group[best.threshold - 1] ?? best.group[best.group.length - 1]
  const end = best.group[best.group.length - 1]
  return {
    tool: best.tool,
    target: best.target,
    count: best.count,
    key: `${best.category}:${tipping?.id ?? ''}`,
    category: best.category,
    severity: best.severity,
    windowMs: first !== undefined && end !== undefined ? end.at + (end.ms ?? 0) - first.at : 0,
    files: best.files,
    detail: best.detail,
  }
}

function add(found: Found[], category: LoopCategory, group: AfterglowCall[], t: [number, number, number], detail: string, count = group.length): void {
  const severity = severityOf(count, t)
  if (severity === null) return
  const last = group[group.length - 1]
  if (last === undefined) return
  // Failures and fence refusals are never mere INFO.
  const raised: Severity = (category === 'blocked-retry' || category === 'repeated-error') && severity === 'info' ? 'warning' : severity
  const files = [...new Set(group.flatMap(r => [...(r.file !== null ? [r.file] : []), ...(r.files ?? [])]))].slice(0, 8)
  // The threshold counts calls for every category but a cycle, which counts rounds.
  found.push({ tool: last.tool, target: last.target, count, category, severity: raised, files, detail, group, threshold: category === 'cycle' ? group.length : t[0] })
}

/**
 * A unit of two or three calls repeating at the end of the list, at least
 * twice over: A B A B A B. Only a unit with a failure or a refusal in it, or
 * one made of reads alone, counts; edit-then-test that passes is progress.
 */
export function cycleOf(rows: readonly AfterglowCall[]): { unit: AfterglowCall[]; times: number; rows: AfterglowCall[] } | null {
  for (const p of [2, 3]) {
    if (rows.length < p * 2) continue
    const unit = rows.slice(-p)
    if (new Set(unit.map(sig)).size < p) continue // `A A` is a plain repeat, not a cycle
    let times = 1
    while (rows.length >= p * (times + 1)) {
      const prev = rows.slice(rows.length - p * (times + 1), rows.length - p * times)
      if (prev.some((r, n) => sig(r) !== sig(unit[n] as AfterglowCall))) break
      times++
    }
    if (times < 2) continue
    const covered = rows.slice(rows.length - p * times)
    const isStuck = covered.some(r => r.isError || r.isBlocked) || unit.every(r => ['read', 'search'].includes(kindOf(r)))
    if (!isStuck) continue
    return { unit, times, rows: covered }
  }
  return null
}

/** One line for a loop, for the toast and the band. */
export function loopText(l: Loop): string {
  const minutes = Math.max(1, Math.round(l.windowMs / 60_000))
  return `${l.severity.toUpperCase()} ${l.category}: ${l.tool} ${l.target} ×${l.count} in ${minutes}m · ${l.detail}`
}

/** The note a CRITICAL loop adds to Claude's tool result, when `loopNudge` is on. */
export function loopNudge(l: Loop): string {
  return `afterglow: this looks like a loop (${l.category}, ${l.count} repeats: ${l.detail}). Consider stepping back: re-read the error, try a different approach, or ask the user.`
}
