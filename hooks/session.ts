// Pure session bookkeeping: no `$`, so the tests drive it directly.
//
// Every tool call goes through beginCall (before it runs) and endCall
// (when it answered or was refused). They keep three things in step:
// `activity` (the newest calls, bounded), `files` (per file) and `totals`
// (exact counts for the session). Every view reads those, nothing else.
import type { AfterglowCall, AfterglowFile, AfterglowFileState, AfterglowKind, AfterglowSession, AfterglowTotals } from '../types'

import { fileOf, isInRepo, relPath, str, tidy } from './paths'
import type { Places } from './paths'
import { bashWrites, isTestCommand, summarizeCommand } from './shell'

export { fileOf, isInRepo, relPath, tidy } from './paths'
export type { Places } from './paths'
export { bashWrites, summarizeCommand } from './shell'

/** The newest calls kept in full. Older ones live on in `totals` and `files`. */
export const ACTIVITY_CAP = 300
export const FILES_CAP = 50000
/** Loop warnings kept for the report. */
export const LOOPS_CAP = 50

export const READS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'LS'])
export const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

const RANK: Record<AfterglowFileState, number> = { read: 1, edited: 2, blocked: 3 }

export function newTotals(): AfterglowTotals {
  return { calls: 0, byKind: {}, errors: 0, blocked: 0, testRuns: 0, testFailures: 0, linesAdded: 0, linesRemoved: 0, loops: { info: 0, warning: 0, critical: 0 } }
}

export function newSession(startedAt: number): AfterglowSession {
  return { startedAt, lastAt: 0, calls: 0, activity: [], files: {}, totals: newTotals(), lastTouchAt: 0, loops: [] }
}

/** A session saved by an older afterglow, given the fields it lacks. */
export function upgradeSession(s: AfterglowSession): AfterglowSession {
  if (s.totals === undefined) {
    const t = newTotals()
    t.calls = s.calls
    for (const r of s.activity) {
      const k = r.kind ?? kindOf(r.tool, {})
      t.byKind[k] = (t.byKind[k] ?? 0) + 1
      if (r.isBlocked) t.blocked++
      else if (r.isError) t.errors++
    }
    s.totals = t
  }
  if (s.lastTouchAt === undefined) s.lastTouchAt = Object.values(s.files).reduce((n, f) => Math.max(n, f.at), 0)
  if (s.loops === undefined) s.loops = []
  return s
}

export function shortTool(tool: string): string {
  if (!tool.startsWith('mcp__')) return tool
  const [, server = '', name = ''] = tool.split('__')
  return `${server}·${name}`
}

type Loose = Record<string, unknown>

/** What kind of call this is. A shell command that runs tests is `test`. */
export function kindOf(tool: string, input: Loose): AfterglowKind {
  switch (tool) {
    case 'Read':
    case 'NotebookRead':
      return 'read'
    case 'Grep':
    case 'Glob':
    case 'LS':
      return 'search'
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'edit'
    case 'Write':
      return 'write'
    case 'Bash': {
      const c = str(input.command)
      return c !== undefined && isTestCommand(c) ? 'test' : 'bash'
    }
    case 'WebFetch':
    case 'WebSearch':
      return 'web'
    case 'Agent':
    case 'Task':
      return 'agent'
    default:
      return 'other'
  }
}

/** What a call is about, for ACTIVITY: a file, a description, a pattern. */
export function targetOf(tool: string, input: Loose, places: Places | string): string {
  const p: Places = typeof places === 'string' ? { cwd: places } : places
  const file = fileOf(input, p.cwd)
  if (file !== null) return tidy(file, p)
  return tidy(rawTarget(tool, input), p)
}

function rawTarget(tool: string, input: Loose): string {
  switch (tool) {
    case 'Bash': {
      const d = str(input.description)?.trim()
      return d !== undefined && d !== '' ? d : summarizeCommand(str(input.command) ?? '')
    }
    case 'Grep':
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

/** Marks a file, keeping the strongest state it has had, and counts the touch. */
export function touch(s: AfterglowSession, file: string, state: AfterglowFileState, at: number, created = false): void {
  if (!isInRepo(file)) return
  const was = s.files[file]
  if (was === undefined && Object.keys(s.files).length >= FILES_CAP) return
  const kept = was !== undefined && RANK[was.state] > RANK[state] ? was.state : state
  const f: AfterglowFile = { ...was, state: kept, at }
  if (state === 'read') f.reads = (f.reads ?? 0) + 1
  else if (state === 'edited') f.edits = (f.edits ?? 0) + 1
  else f.blocks = (f.blocks ?? 0) + 1
  if (created) f.created = true
  s.files[file] = f
  s.lastTouchAt = Math.max(s.lastTouchAt ?? 0, at)
}

export type CallStart = {
  id: string
  at: number
  tool: string
  input: Loose
  cwd: string
  home?: string
  tmp?: string
  agent: string | null
}

export function beginCall(s: AfterglowSession, c: CallStart): AfterglowCall {
  const kind = kindOf(c.tool, c.input)
  const row: AfterglowCall = {
    id: c.id,
    at: c.at,
    tool: shortTool(c.tool),
    target: targetOf(c.tool, c.input, { cwd: c.cwd, home: c.home, tmp: c.tmp }),
    file: fileOf(c.input, c.cwd),
    ms: null,
    isError: false,
    isBlocked: false,
    agent: c.agent,
    kind,
  }
  if (c.tool === 'Bash') {
    const command = str(c.input.command)
    const files = command === undefined ? [] : bashWrites(command, c.cwd)
    if (files.length > 0) row.files = files
  }
  s.activity.push(row)
  if (s.activity.length > ACTIVITY_CAP) s.activity.splice(0, s.activity.length - ACTIVITY_CAP)
  s.calls++
  const t = (s.totals ??= newTotals())
  t.calls++
  t.byKind[kind] = (t.byKind[kind] ?? 0) + 1
  s.lastAt = Math.max(s.lastAt, c.at)
  return row
}

export type CallEnd = {
  id: string
  tool: string
  at: number
  ms: number
  isError: boolean
  isBlocked?: boolean
  /** Why the fence refused it. */
  reason?: string
  /** For a blocked shell command: the files it was refused for. */
  blockedFiles?: string[]
  /** The error text as the model read it. */
  errorText?: string
  /** What the tool reported: `create` or `update` (Write), and its patch. */
  result?: unknown
}

/** Records a call's end and lights its file on the map. */
export function endCall(s: AfterglowSession, c: CallEnd): void {
  let row: AfterglowCall | undefined
  for (let i = s.activity.length - 1; i >= 0; i--) {
    if (s.activity[i]?.id === c.id) {
      row = s.activity[i]
      break
    }
  }
  if (row === undefined || row.ms !== null) return
  row.ms = c.ms
  row.isError = c.isError
  row.isBlocked = c.isBlocked === true
  const t = (s.totals ??= newTotals())
  const end = c.at + c.ms
  s.lastAt = Math.max(s.lastAt, end)
  if (row.isBlocked) {
    t.blocked++
    if (c.reason !== undefined) row.reason = c.reason
    if (c.blockedFiles !== undefined && c.blockedFiles.length > 0) row.files = c.blockedFiles
    const files = row.file !== null ? [row.file] : (c.blockedFiles ?? [])
    for (const f of files) touch(s, f, 'blocked', end)
    return
  }
  if (row.kind === 'test') {
    t.testRuns++
    if (c.isError) t.testFailures++
  }
  if (c.isError) {
    t.errors++
    if (c.errorText !== undefined && c.errorText.trim() !== '') {
      row.err = errorFingerprint(c.errorText)
      row.errText = errorLine(c.errorText)
    }
    return
  }
  const lines = patchLines(c.result)
  if (lines !== null) {
    row.added = lines.added
    row.removed = lines.removed
    t.linesAdded += lines.added
    t.linesRemoved += lines.removed
  }
  if (row.file === null) return
  if (WRITES.has(c.tool)) touch(s, row.file, 'edited', end, isCreate(c.result))
  else if (READS.has(c.tool)) touch(s, row.file, 'read', end)
}

const isCreate = (result: unknown): boolean => result !== null && typeof result === 'object' && (result as Loose).type === 'create'

/** Lines added and removed in a tool's `structuredPatch`, or null when it has none. */
export function patchLines(result: unknown): { added: number; removed: number } | null {
  if (result === null || typeof result !== 'object') return null
  const patch = (result as Loose).structuredPatch
  if (!Array.isArray(patch)) return null
  let added = 0
  let removed = 0
  for (const hunk of patch) {
    const lines = hunk !== null && typeof hunk === 'object' ? (hunk as Loose).lines : undefined
    if (!Array.isArray(lines)) continue
    for (const l of lines) {
      if (typeof l !== 'string') continue
      if (l.startsWith('+')) added++
      else if (l.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

/**
 * An error's text with what changes between equal errors taken out (numbers,
 * hex ids, paths, times, colors), so two runs failing the same way match.
 */
export function normalizeError(text: string): string {
  return text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/(?:[A-Za-z]:)?(?:\/[^\s:'"()]+)+/g, '<path>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/\d+(?:\.\d+)?(?:ms|s|m)?\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600)
}

/** FNV-1a over the normalized error: short, stable, never the text itself. */
export function errorFingerprint(text: string): string {
  const s = normalizeError(text)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** The line of an error worth showing: the first that says something, short. */
export function errorLine(text: string): string {
  const lines = text.split('\n').map(l => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim())
  const good = lines.find(l => /error|fail|exception|cannot|not found|denied|refused|✕|✗/i.test(l)) ?? lines.find(l => l !== '') ?? ''
  return good.length > 160 ? `${good.slice(0, 159)}…` : good
}

/** The row the band shows: the one running, else the newest. */
export function currentCall(s: AfterglowSession): AfterglowCall | undefined {
  for (let i = s.activity.length - 1; i >= 0; i--) {
    const r = s.activity[i]
    if (r !== undefined && r.ms === null) return r
  }
  return s.activity[s.activity.length - 1]
}

/** True when a repo-relative file lies inside one of the fence's folders. */
export function isFileInside(file: string, fence: readonly string[]): boolean {
  if (fence.length === 0) return true
  return fence.some(p => file === p || file.startsWith(`${p}/`))
}

/**
 * `/fence` arguments as repo-relative folders: `src/ui/`, `./src/ui` and an
 * absolute path inside the repo all become `src/ui`. What climbs out of the
 * repo, or names the root itself, is dropped.
 */
export function parseFence(args: string, cwd: string): string[] {
  const out: string[] = []
  for (const word of args.split(/[\s,]+/)) {
    if (word === '') continue
    const rel = relPath(word, cwd).replace(/^(\.\/)+/, '').replace(/\/+$/, '')
    if (rel === '' || !isInRepo(rel) || out.includes(rel)) continue
    out.push(rel)
  }
  return out
}

/** The folders of the files edited so far: what `f` fences to. */
export function editedFolders(s: AfterglowSession): string[] {
  const out = new Set<string>()
  for (const [file, f] of Object.entries(s.files)) {
    if (f.state !== 'edited') continue
    const cut = file.lastIndexOf('/')
    if (cut > 0) out.add(file.slice(0, cut))
  }
  return [...out].sort()
}
