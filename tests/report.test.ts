// Session reports and git correlation: exact counts, honest attribution.
import { expect, test } from 'claude-code/testing'

import { correlate, correlationLines, parseStatus } from '../hooks/git'
import { buildReport, compareReports, historyLines, pushHistory, reportMarkdown, reportOf } from '../hooks/report'
import { beginCall, endCall, newSession } from '../hooks/session'

const NOW = Date.UTC(2026, 10, 28, 12)
const NO_FENCE = { allow: [], deny: [], strict: false }

function session() {
  const s = newSession(NOW - 600_000)
  const calls: [string, Record<string, unknown>, Partial<{ isError: boolean; isBlocked: boolean; errorText: string; result: unknown }>][] = [
    ['Read', { file_path: '/repo/src/ui/a.ts' }, {}],
    ['Edit', { file_path: '/repo/src/ui/a.ts' }, { result: { structuredPatch: [{ lines: ['+x', '-y'] }] } }],
    ['Write', { file_path: '/repo/src/ui/new.ts' }, { result: { type: 'create', structuredPatch: [{ lines: ['+1', '+2'] }] } }],
    ['Bash', { command: 'npm test' }, { isError: true, errorText: 'FAIL a.test.ts' }],
    ['Bash', { command: 'sed -i s/a/b/ src/ui/b.ts' }, {}],
    ['Edit', { file_path: '/repo/src/api/x.ts' }, { isError: true, isBlocked: true }],
  ]
  calls.forEach(([tool, input, o], n) => {
    beginCall(s, { id: `c${n}`, at: NOW - 60_000 + n * 1000, tool, input, cwd: '/repo', agent: null })
    endCall(s, { id: `c${n}`, tool, at: NOW - 60_000 + n * 1000, ms: 10, isError: o.isError === true, isBlocked: o.isBlocked, errorText: o.errorText, result: o.result })
  })
  return s
}

test('the report counts what was observed, exactly', () => {
  const r = buildReport(session(), { repo: 'app', rules: { allow: ['src/ui'], deny: [], strict: false }, now: NOW, usage: { usd: 0.42 } })
  expect(r.activity.toolCalls).toBe(6)
  expect(r.activity.filesRead).toBe(1)
  expect(r.activity.filesEdited).toBe(2)
  expect(r.activity.filesCreated).toBe(1)
  expect(r.activity.linesAdded).toBe(3)
  expect(r.activity.linesRemoved).toBe(1)
  expect(r.intelligence.testRuns).toBe(1)
  expect(r.intelligence.testFailures).toBe(1)
  expect(r.intelligence.failedCommands[0]).toEqual({ target: 'npm test', count: 1, error: 'FAIL a.test.ts' })
  expect(r.fence.blocked).toBe(1)
  expect(r.fence.blockedPaths).toEqual(['src/api/x.ts'])
  expect(r.topFolders[0]?.folder).toBe('src/ui')
})

test('Markdown keeps estimates apart from measurements, and round-trips through the store', () => {
  const r = buildReport(session(), { repo: 'app', rules: NO_FENCE, now: NOW, usage: { usd: 0.42, ctx: 61 } })
  const md = reportMarkdown(r)
  expect(md).toContain('# afterglow session report: app')
  expect(md).toContain('## Estimates (from Claude Code, not measured by afterglow)')
  expect(md).toContain('~$0.42')
  expect(md).toContain('No fence was set.')
  expect(reportOf(JSON.parse(JSON.stringify(r)))?.activity.toolCalls).toBe(6)
  expect(reportOf({ version: 2 })).toBeNull()
})

test('history is bounded, newest last, and compares two sessions', () => {
  const a = buildReport(newSession(NOW - 9_000_000), { repo: 'app', rules: NO_FENCE, now: NOW - 8_000_000 })
  const b = buildReport(session(), { repo: 'app', rules: NO_FENCE, now: NOW })
  let h = pushHistory(undefined, a, 2)
  h = pushHistory(h, b, 2)
  h = pushHistory(h, b, 2)
  expect(h.length).toBe(2)
  expect(pushHistory(h, b, 0)).toEqual([])
  expect(historyLines(h)[0]).toContain('6 calls')
  expect(compareReports(a, b)).toContain('Tool calls: 0 → 6 (+6)')
})

test('git status -z is parsed, renames included', () => {
  const st = parseStatus(' M src/a.ts\0?? new.ts\0R  b2.ts\0b.ts\0 D gone.ts\0')
  expect(st).toEqual({ 'src/a.ts': ' M', 'new.ts': '??', 'b2.ts': 'R ', 'gone.ts': ' D' })
})

test('correlation keeps observed activity apart from repository state', () => {
  const s = session()
  const base = parseStatus(' M README.md\0')
  const now = parseStatus(' M README.md\0 M src/ui/a.ts\0?? src/ui/new.ts\0 M src/ui/b.ts\0 M package-lock.json\0 M src/api/y.ts\0')
  const c = correlate(s, base, now, { allow: ['src/ui'], deny: [], strict: false })
  expect(c.confirmed.map(x => x.path)).toEqual(['src/ui/a.ts', 'src/ui/b.ts', 'src/ui/new.ts'])
  expect(c.confirmed.find(x => x.path === 'src/ui/b.ts')?.observed).toBe('shell')
  expect(c.unobserved.map(x => x.path)).toEqual(['package-lock.json', 'src/api/y.ts'])
  expect(c.preexisting.map(x => x.path)).toEqual(['README.md'])
  expect(c.created).toEqual(['src/ui/new.ts'])
  expect(c.outsideFence).toEqual(['README.md', 'package-lock.json', 'src/api/y.ts'])
  const lines = correlationLines(c).join('\n')
  expect(lines).toContain('no edit observed (a command, you, or another tool)')
})

test('an edit that left no change in git is reported as such, and a missing baseline is said', () => {
  const s = session()
  const c = correlate(s, null, {}, NO_FENCE)
  expect(c.noNetChange.map(x => x.path)).toEqual(['src/ui/a.ts', 'src/ui/b.ts', 'src/ui/new.ts'])
  expect(correlationLines(c).join('\n')).toContain('No git snapshot from the session start')
})
