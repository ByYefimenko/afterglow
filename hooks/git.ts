// Git correlation: what Claude was seen doing, set beside what the
// repository says changed. Pure: register.tsx runs `git status` and hands
// the output here.
//
// It never says Claude made a change. A file can change because of a
// command Claude ran (a formatter, a build), because of you, or because of
// another tool; and a file Claude edited can end up unchanged. Each file is
// reported with both sides: the repository's state and what was observed.
import type { AfterglowSession } from '../types'

import { judge } from './fence'
import type { FenceRules } from './fence'

/** Cap on the paths a status keeps: a huge dirty tree is summarized, not stored whole. */
export const STATUS_CAP = 2000

export const STATUS_ARGV = ['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'] as const

/** `git status --porcelain=v1 -z` → path → two-letter XY code (`??` untracked). */
export function parseStatus(out: string): Record<string, string> {
  const res: Record<string, string> = {}
  const parts = out.split('\0')
  let n = 0
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? ''
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const path = entry.slice(3)
    // A rename or copy is followed by its source path.
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') i++
    if (n >= STATUS_CAP) break
    res[path] = xy
    n++
  }
  return res
}

export type GitChange = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'clean'

export function changeOf(xy: string | undefined): GitChange {
  if (xy === undefined) return 'clean'
  if (xy === '??') return 'untracked'
  if (xy.includes('D')) return 'deleted'
  if (xy.includes('R') || xy.includes('C')) return 'renamed'
  if (xy.includes('A')) return 'added'
  return 'modified'
}

/** What afterglow observed for a file. */
export type Observed = 'edited' | 'shell' | 'blocked' | 'read' | 'none'

export type FileCorrelation = {
  path: string
  git: GitChange
  observed: Observed
  /** It was already changed when the session began. */
  wasDirty: boolean
  /** The fence was on and does not allow writes here. */
  isOutsideFence: boolean
}

export type Correlation = {
  /** Observed edit, and the repository shows a change. */
  confirmed: FileCorrelation[]
  /** Observed edit, but no change now (reverted, identical, or ignored by git). */
  noNetChange: FileCorrelation[]
  /** Changed since the session began with no edit observed: a command, you, or another tool. */
  unobserved: FileCorrelation[]
  /** Changed before the session began, untouched since by any observed call. */
  preexisting: FileCorrelation[]
  created: string[]
  deleted: string[]
  /** Changed files the fence's allow rules do not cover. */
  outsideFence: string[]
  /** Files read and never changed. */
  readOnly: number
  /** False when no baseline was taken at session start. */
  hasBaseline: boolean
}

/** Files a successful shell command plainly wrote. */
function shellWritten(s: AfterglowSession): Set<string> {
  const out = new Set<string>()
  for (const r of s.activity) if (!r.isBlocked && !r.isError && r.ms !== null && r.files !== undefined) for (const f of r.files) out.add(f)
  return out
}

/**
 * Sets the session's observed activity beside two `git status` snapshots:
 * `base` at session start (null when none was taken) and `now`.
 */
export function correlate(s: AfterglowSession, base: Record<string, string> | null | undefined, now: Record<string, string>, rules: FenceRules): Correlation {
  const shell = shellWritten(s)
  const paths = new Set<string>([...Object.keys(now), ...Object.keys(s.files).filter(f => s.files[f]?.state !== 'read'), ...shell])
  const out: Correlation = { confirmed: [], noNetChange: [], unobserved: [], preexisting: [], created: [], deleted: [], outsideFence: [], readOnly: 0, hasBaseline: base != null }
  for (const f of Object.values(s.files)) if (f.state === 'read') out.readOnly++
  for (const path of [...paths].sort()) {
    const f = s.files[path]
    const observed: Observed = f?.state === 'edited' ? 'edited' : shell.has(path) ? 'shell' : f?.state === 'blocked' ? 'blocked' : f?.state === 'read' ? 'read' : 'none'
    const git = changeOf(now[path])
    const wasDirty = base?.[path] !== undefined
    const isOutsideFence = rules.allow.length > 0 && git !== 'clean' && !judge(rules, path, 'write').ok
    const c: FileCorrelation = { path, git, observed, wasDirty, isOutsideFence }
    if (git === 'clean') {
      if (observed === 'edited' || observed === 'shell') out.noNetChange.push(c)
      continue
    }
    if (f?.state === 'read' && observed === 'read') out.readOnly--
    if (git === 'untracked' || git === 'added') out.created.push(path)
    if (git === 'deleted') out.deleted.push(path)
    if (isOutsideFence) out.outsideFence.push(path)
    if (observed === 'edited' || observed === 'shell') out.confirmed.push(c)
    else if (wasDirty) out.preexisting.push(c)
    else out.unobserved.push(c)
  }
  return out
}

/** The correlation as short text lines for `/afterglow git` and the report. */
export function correlationLines(c: Correlation, max = 8): string[] {
  const list = (xs: string[]) => (xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} +${xs.length - max} more`)
  const lines: string[] = []
  lines.push(`Changed with an observed edit: ${c.confirmed.length}${c.confirmed.length > 0 ? ` (${list(c.confirmed.map(x => x.path))})` : ''}`)
  if (c.noNetChange.length > 0) lines.push(`Edited, but no change in git now: ${c.noNetChange.length} (${list(c.noNetChange.map(x => x.path))})`)
  if (c.unobserved.length > 0) lines.push(`Changed with no edit observed (a command, you, or another tool): ${c.unobserved.length} (${list(c.unobserved.map(x => x.path))})`)
  if (c.preexisting.length > 0) lines.push(`Already changed before the session: ${c.preexisting.length}`)
  if (c.created.length > 0) lines.push(`New files: ${list(c.created)}`)
  if (c.deleted.length > 0) lines.push(`Deleted files: ${list(c.deleted)}`)
  if (c.outsideFence.length > 0) lines.push(`Changed outside the fence's allowed paths: ${list(c.outsideFence)}`)
  if (!c.hasBaseline) lines.push('No git snapshot from the session start: changes made before it cannot be told apart.')
  return lines
}
