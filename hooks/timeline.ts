// The timeline: the session's calls in order, filtered, searched and with
// repeats folded. It reads the same `activity` the map and the loop signal
// read; there is no second store. Pure, so tests drive it.
import type { AfterglowCall, AfterglowFile, AfterglowFilter, AfterglowKind, AfterglowSession } from '../types'

export const FILTERS: readonly AfterglowFilter[] = ['all', 'reads', 'edits', 'shell', 'errors', 'blocked']

export const nextFilter = (f: AfterglowFilter): AfterglowFilter => FILTERS[(FILTERS.indexOf(f) + 1) % FILTERS.length] ?? 'all'

const KINDS: Record<'reads' | 'edits' | 'shell', readonly AfterglowKind[]> = {
  reads: ['read', 'search'],
  edits: ['edit', 'write'],
  shell: ['bash', 'test'],
}

export type Status = 'running' | 'ok' | 'error' | 'blocked'

export const statusOf = (r: AfterglowCall): Status => (r.ms === null ? 'running' : r.isBlocked ? 'blocked' : r.isError ? 'error' : 'ok')

export function matchesFilter(r: AfterglowCall, f: AfterglowFilter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'errors':
      return r.isError && !r.isBlocked
    case 'blocked':
      return r.isBlocked
    default:
      return KINDS[f].includes(r.kind ?? 'other')
  }
}

/** A filename search: case-insensitive, over the target, the file and the files a command writes. */
export function matchesQuery(r: AfterglowCall, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  if (r.target.toLowerCase().includes(q)) return true
  if (r.file !== null && r.file.toLowerCase().includes(q)) return true
  return (r.files ?? []).some(f => f.toLowerCase().includes(q))
}

/** Consecutive calls with the same tool, target and outcome, folded into one entry. */
export type TimelineEntry = {
  first: AfterglowCall
  last: AfterglowCall
  count: number
  status: Status
  /** Total time of the folded calls; null while one runs. */
  ms: number | null
}

export function timeline(s: AfterglowSession, filter: AfterglowFilter, query: string): TimelineEntry[] {
  const out: TimelineEntry[] = []
  for (const r of s.activity) {
    if (!matchesFilter(r, filter) || !matchesQuery(r, query)) continue
    const status = statusOf(r)
    const prev = out[out.length - 1]
    if (prev !== undefined && prev.status === status && status !== 'running' && prev.last.tool === r.tool && prev.last.target === r.target && prev.last.agent === r.agent) {
      prev.last = r
      prev.count++
      prev.ms = prev.ms === null || r.ms === null ? null : prev.ms + r.ms
      continue
    }
    out.push({ first: r, last: r, count: 1, status, ms: r.ms })
  }
  return out
}

/** A file's activity for the whole session, for the search's summary line. */
export type FileSummary = { file: string; reads: number; edits: number; blocks: number; created: boolean; at: number }

/** The files whose path holds the query, busiest first. */
export function fileSummaries(files: Record<string, AfterglowFile>, query: string, max = 3): FileSummary[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  return Object.entries(files)
    .filter(([f]) => f.toLowerCase().includes(q))
    .map(([file, v]) => ({ file, reads: v.reads ?? 0, edits: v.edits ?? 0, blocks: v.blocks ?? 0, created: v.created === true, at: v.at }))
    .sort((a, b) => b.edits + b.reads + b.blocks - (a.edits + a.reads + a.blocks) || b.at - a.at)
    .slice(0, max)
}
