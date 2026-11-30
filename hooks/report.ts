// The session report: what afterglow saw, in numbers it can stand behind.
// Pure: built from the session's event store; register.tsx saves, prints
// and exports it.
//
// Every count is exact for the calls afterglow observed while it was
// loaded. The cost and context figures are Claude Code's own estimates and
// are marked so. Nothing here is guessed from file contents.
import type { AfterglowKind, AfterglowSession } from '../types'

import type { FenceRules } from './fence'
import { isFenceOn, rulesText } from './fence'
import type { Correlation } from './git'
import { correlationLines } from './git'
import { dirOf } from './paths'
import { fmtDur } from './text'

export type SessionReport = {
  version: 1
  /** The repository folder's name (not its full path). */
  repo: string
  startedAt: number
  endedAt: number
  activity: {
    toolCalls: number
    byKind: Partial<Record<AfterglowKind, number>>
    filesRead: number
    filesEdited: number
    filesCreated: number
    linesAdded: number
    linesRemoved: number
    errors: number
  }
  intelligence: {
    loops: { info: number; warning: number; critical: number }
    loopList: { category: string; severity: string; tool: string; target: string; count: number }[]
    testRuns: number
    testFailures: number
    failedCommands: { target: string; count: number; error: string }[]
  }
  fence: {
    rules: string
    strict: boolean
    passed: number
    blocked: number
    blockedPaths: string[]
  }
  topFiles: { file: string; reads: number; edits: number; blocks: number }[]
  topFolders: { folder: string; reads: number; edits: number }[]
  git: { lines: string[]; changed: number; outsideFence: number } | null
  /** Claude Code's estimates, never afterglow's measurements. */
  estimates: { costUsd?: number; contextPercent?: number }
}

export function buildReport(s: AfterglowSession, o: { repo: string; rules: FenceRules; now: number; git?: Correlation | null; usage?: { usd?: number; ctx?: number } }): SessionReport {
  const t = s.totals
  const files = Object.entries(s.files)
  const byFolder = new Map<string, { reads: number; edits: number }>()
  for (const [f, v] of files) {
    const d = dirOf(f) || '.'
    const e = byFolder.get(d) ?? { reads: 0, edits: 0 }
    e.reads += v.reads ?? 0
    e.edits += v.edits ?? 0
    byFolder.set(d, e)
  }
  const failed = new Map<string, { count: number; error: string }>()
  for (const r of s.activity) {
    if (!r.isError || r.isBlocked || (r.kind !== 'bash' && r.kind !== 'test')) continue
    const e = failed.get(r.target) ?? { count: 0, error: '' }
    e.count++
    if (r.errText !== undefined) e.error = r.errText
    failed.set(r.target, e)
  }
  const blockedPaths = [...new Set(files.filter(([, v]) => (v.blocks ?? 0) > 0).map(([f]) => f))].sort()
  const usage = o.usage ?? {}
  return {
    version: 1,
    repo: o.repo,
    startedAt: s.startedAt,
    endedAt: o.now,
    activity: {
      toolCalls: t?.calls ?? s.calls,
      byKind: { ...(t?.byKind ?? {}) },
      filesRead: files.filter(([, v]) => (v.reads ?? 0) > 0 || v.state === 'read').length,
      filesEdited: files.filter(([, v]) => (v.edits ?? 0) > 0 || v.state === 'edited').length,
      filesCreated: files.filter(([, v]) => v.created === true).length,
      linesAdded: t?.linesAdded ?? 0,
      linesRemoved: t?.linesRemoved ?? 0,
      errors: t?.errors ?? 0,
    },
    intelligence: {
      loops: { ...(t?.loops ?? { info: 0, warning: 0, critical: 0 }) },
      loopList: (s.loops ?? []).slice(-10).map(l => ({ category: l.category, severity: l.severity, tool: l.tool, target: l.target, count: l.count })),
      testRuns: t?.testRuns ?? 0,
      testFailures: t?.testFailures ?? 0,
      failedCommands: [...failed.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 5)
        .map(([target, v]) => ({ target, count: v.count, error: v.error })),
    },
    fence: { rules: isFenceOn(o.rules) ? rulesText(o.rules, ' ') : '', strict: o.rules.strict, passed: t?.fencePassed ?? 0, blocked: t?.blocked ?? 0, blockedPaths: blockedPaths.slice(0, 20) },
    topFiles: files
      .map(([file, v]) => ({ file, reads: v.reads ?? 0, edits: v.edits ?? 0, blocks: v.blocks ?? 0 }))
      .sort((a, b) => b.edits * 3 + b.reads + b.blocks * 2 - (a.edits * 3 + a.reads + a.blocks * 2) || a.file.localeCompare(b.file))
      .slice(0, 10),
    topFolders: [...byFolder.entries()]
      .map(([folder, v]) => ({ folder, ...v }))
      .sort((a, b) => b.edits * 3 + b.reads - (a.edits * 3 + a.reads) || a.folder.localeCompare(b.folder))
      .slice(0, 8),
    git: o.git == null ? null : { lines: correlationLines(o.git), changed: o.git.confirmed.length + o.git.unobserved.length + o.git.preexisting.length, outsideFence: o.git.outsideFence.length },
    estimates: { ...(usage.usd !== undefined ? { costUsd: usage.usd } : {}), ...(usage.ctx !== undefined ? { contextPercent: usage.ctx } : {}) },
  }
}

const p2 = (n: number) => String(n).padStart(2, '0')
const stamp = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** The report as Markdown: what `/afterglow report` prints and `export` writes. */
export function reportMarkdown(r: SessionReport): string {
  const a = r.activity
  const i = r.intelligence
  const kinds = Object.entries(a.byKind)
    .sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0))
    .map(([k, n]) => `${k} ${n}`)
    .join(' · ')
  const out: string[] = []
  out.push(`# afterglow session report: ${r.repo}`, '')
  out.push(`${stamp(r.startedAt)} → ${stamp(r.endedAt)} (${fmtDur(Math.max(0, r.endedAt - r.startedAt))})`, '')
  out.push('## Activity', '')
  out.push(`- Tool calls: ${a.toolCalls}${kinds !== '' ? ` (${kinds})` : ''}`)
  out.push(`- Files read: ${a.filesRead} · edited: ${a.filesEdited} · created: ${a.filesCreated}`)
  out.push(`- Lines added / removed (as Edit and Write reported): +${a.linesAdded} / -${a.linesRemoved}`)
  out.push(`- Failed calls: ${a.errors}`, '')
  out.push('## Intelligence', '')
  out.push(`- Loop warnings: ${i.loops.info} info · ${i.loops.warning} warning · ${i.loops.critical} critical`)
  for (const l of i.loopList) out.push(`  - ${l.severity.toUpperCase()} ${l.category}: ${l.tool} ${l.target} ×${l.count}`)
  out.push(`- Test runs: ${i.testRuns} (${i.testFailures} failed)`)
  if (i.failedCommands.length > 0) {
    out.push('- Failed commands:')
    for (const c of i.failedCommands) out.push(`  - ${c.target} ×${c.count}${c.error !== '' ? `: ${c.error}` : ''}`)
  }
  out.push('', '## Fence', '')
  if (r.fence.rules === '') out.push('- No fence was set.')
  else {
    out.push(`- Rules: ${r.fence.rules}${r.fence.strict ? ' (strict)' : ''}`)
    out.push(`- Calls checked and allowed: ${r.fence.passed} · refused: ${r.fence.blocked}`)
    if (r.fence.blockedPaths.length > 0) out.push(`- Refused paths: ${r.fence.blockedPaths.join(', ')}`)
  }
  if (r.topFiles.length > 0) {
    out.push('', '## Busiest files', '')
    for (const f of r.topFiles) out.push(`- ${f.file}: ${f.reads} read · ${f.edits} edit${f.blocks > 0 ? ` · ${f.blocks} refused` : ''}`)
  }
  if (r.topFolders.length > 0) {
    out.push('', '## Busiest folders', '')
    for (const f of r.topFolders) out.push(`- ${f.folder}/: ${f.reads} read · ${f.edits} edit`)
  }
  if (r.git !== null) {
    out.push('', '## Git (repository state, not attribution)', '')
    for (const l of r.git.lines) out.push(`- ${l}`)
  }
  out.push('', '## Estimates (from Claude Code, not measured by afterglow)', '')
  out.push(`- Cost: ${r.estimates.costUsd !== undefined ? `~$${r.estimates.costUsd.toFixed(2)}` : 'unknown'} · context used: ${r.estimates.contextPercent !== undefined ? `${Math.round(r.estimates.contextPercent)}%` : 'unknown'}`)
  out.push('', '_Counts cover the tool calls afterglow observed while it was loaded. What commands did on their own is not observed._')
  return out.join('\n')
}

/** Reads a stored report back; null for anything that is not one. */
export function reportOf(v: unknown): SessionReport | null {
  if (v === null || typeof v !== 'object') return null
  const r = v as Partial<SessionReport>
  if (r.version !== 1 || typeof r.startedAt !== 'number' || r.activity === undefined || r.intelligence === undefined || r.fence === undefined) return null
  return r as SessionReport
}

/** Adds a report to a bounded history, newest last, dropping one with the same start. */
export function pushHistory(history: unknown, r: SessionReport, keep: number): SessionReport[] {
  const list = (Array.isArray(history) ? history : []).map(reportOf).filter((x): x is SessionReport => x !== null && x.startedAt !== r.startedAt)
  if (keep <= 0) return []
  return [...list, r].slice(-keep)
}

/** One line per past session, newest first. */
export function historyLines(history: readonly SessionReport[]): string[] {
  return [...history].reverse().map(r => `${stamp(r.startedAt)} · ${fmtDur(Math.max(0, r.endedAt - r.startedAt))} · ${r.activity.toolCalls} calls · ${r.activity.filesEdited} edited · ${r.fence.blocked} refused · ${r.intelligence.loops.warning + r.intelligence.loops.critical} loop warnings`)
}

/** Two sessions side by side: `b` (newer) against `a`. */
export function compareReports(a: SessionReport, b: SessionReport): string[] {
  const row = (name: string, x: number, y: number) => {
    const d = y - x
    return `${name}: ${x} → ${y} (${d > 0 ? '+' : ''}${d})`
  }
  return [
    `Comparing ${stamp(a.startedAt)} → ${stamp(b.startedAt)}`,
    row('Tool calls', a.activity.toolCalls, b.activity.toolCalls),
    row('Files edited', a.activity.filesEdited, b.activity.filesEdited),
    row('Files created', a.activity.filesCreated, b.activity.filesCreated),
    row('Failed calls', a.activity.errors, b.activity.errors),
    row('Test runs', a.intelligence.testRuns, b.intelligence.testRuns),
    row('Test failures', a.intelligence.testFailures, b.intelligence.testFailures),
    row('Fence refusals', a.fence.blocked, b.fence.blocked),
    row('Loop warnings', a.intelligence.loops.warning + a.intelligence.loops.critical, b.intelligence.loops.warning + b.intelligence.loops.critical),
  ]
}
