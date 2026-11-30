// Loop detection: categories, severities, windows and the false positives it avoids.
import { expect, test } from 'claude-code/testing'

import { cycleOf, DEFAULT_LOOP, loopConfig, loopOf, loopText } from '../hooks/loop'
import { beginCall, endCall, newSession } from '../hooks/session'

const NOW = Date.UTC(2026, 10, 28, 12)

type Step = { tool: string; input: Record<string, unknown>; isError?: boolean; err?: string; isBlocked?: boolean; agent?: string; gapMs?: number }

function run(steps: Step[]) {
  const s = newSession(NOW - 3_600_000)
  let at = NOW - 30 * 60_000
  steps.forEach((c, n) => {
    at += c.gapMs ?? 1000
    beginCall(s, { id: `c${n}`, at, tool: c.tool, input: c.input, cwd: '/repo', agent: c.agent ?? null })
    endCall(s, { id: `c${n}`, tool: c.tool, at, ms: 100, isError: c.isError === true || c.isBlocked === true, isBlocked: c.isBlocked, errorText: c.err })
  })
  return s
}

const read = (f: string): Step => ({ tool: 'Read', input: { file_path: `/repo/${f}` } })
const edit = (f: string, isBlocked = false): Step => ({ tool: 'Edit', input: { file_path: `/repo/${f}` }, isBlocked })
const bash = (command: string, err?: string): Step => ({ tool: 'Bash', input: { command }, isError: err !== undefined, err })
const times = (n: number, s: Step) => Array.from({ length: n }, () => s)

test('re-reading a file after editing it is not a loop', () => {
  expect(loopOf(run([read('a.ts'), edit('a.ts'), read('a.ts'), edit('a.ts'), read('a.ts')]))).toBeNull()
})

test('reads escalate: INFO at 3, WARNING at 5, CRITICAL at 8', () => {
  expect(loopOf(run(times(3, read('a.ts'))))?.severity).toBe('info')
  expect(loopOf(run(times(5, read('a.ts'))))?.severity).toBe('warning')
  const l = loopOf(run(times(8, read('a.ts'))))
  expect(l?.severity).toBe('critical')
  expect(l?.category).toBe('repeated-read')
  expect(l?.files).toEqual(['a.ts'])
})

test('a test failing the same way is a repeated test, even with edits between', () => {
  const fail = bash('npm test', 'FAIL src/a.test.ts\n  Expected 3, received 4 (12ms)')
  const fail2 = bash('npm test', 'FAIL src/a.test.ts\n  Expected 3, received 4 (15ms)')
  const l = loopOf(run([fail, edit('a.ts'), fail2, edit('a.ts'), fail, edit('a.ts'), fail2]))
  expect(l?.category).toBe('repeated-test')
  expect(l?.count).toBe(4)
  expect(l?.severity).toBe('warning')
  expect(l?.detail).toContain('the same way')
})

test('a passing test suite re-run with edits between is honest work', () => {
  expect(loopOf(run([edit('a.ts'), bash('npm test'), edit('a.ts'), bash('npm test'), edit('b.ts'), bash('npm test'), edit('b.ts'), bash('npm test')]))).toBeNull()
})

test('the same error from different commands is a repeated error, at least a WARNING', () => {
  const err = 'Error: Cannot find module "left-pad"'
  const l = loopOf(run([bash('node a.js', err), bash('node b.js', err), bash('npm run build', err)]))
  expect(l?.category).toBe('repeated-error')
  expect(l?.severity).toBe('warning')
  expect(l?.detail).toContain('Cannot find module')
})

test('a shell command failing again and again is a failing command', () => {
  const l = loopOf(run([bash('make deploy', 'boom 1'), edit('x.ts'), bash('make deploy', 'other 2'), read('y.ts'), bash('make deploy', 'third')]))
  expect(l?.category).toBe('failing-command')
  expect(l?.count).toBe(3)
})

test('edits pile up on one file with no passing test: a repeated edit', () => {
  expect(loopOf(run(times(5, edit('a.ts'))))?.category).toBe('repeated-edit')
  expect(loopOf(run([...times(3, edit('a.ts')), bash('npm test'), ...times(2, edit('a.ts'))]))).toBeNull()
})

test('calls the fence keeps refusing are a blocked retry', () => {
  const l = loopOf(run(times(3, edit('src/api/a.ts', true))))
  expect(l?.category).toBe('blocked-retry')
  expect(l?.severity).toBe('warning')
})

test('an A→B→A→B cycle with failures in it is caught; one that passes is not', () => {
  const s = run([read('a.ts'), bash('npm run lint', 'lint error'), read('a.ts'), bash('npm run lint', 'lint error'), read('a.ts'), bash('npm run lint', 'lint error')])
  const c = cycleOf(s.activity)
  expect(c?.times).toBe(3)
  const ok = run([edit('a.ts'), bash('npm run build'), edit('a.ts'), bash('npm run build'), edit('a.ts'), bash('npm run build')])
  expect(cycleOf(ok.activity)).toBeNull()
})

test('repeats outside the time window do not count', () => {
  const l = loopOf(run([read('a.ts'), { ...read('a.ts'), gapMs: 20 * 60_000 }, read('a.ts')]))
  expect(l).toBeNull()
})

test('each agent is judged apart: a subagent and the main loop do not add up', () => {
  const s = run([read('a.ts'), { ...read('a.ts'), agent: 'sub' }, read('a.ts'), { ...read('a.ts'), agent: 'sub' }])
  expect(loopOf(s)).toBeNull()
  expect(loopOf(run(times(3, { ...read('a.ts'), agent: 'sub' })))?.count).toBe(3)
})

test('sensitivity moves the thresholds; the window is configurable', () => {
  expect(loopOf(run(times(2, read('a.ts'))), loopConfig('high', 10))?.severity).toBe('info')
  expect(loopOf(run(times(3, read('a.ts'))), loopConfig('low', 10))).toBeNull()
  expect(loopConfig('normal', 30).windowMs).toBe(30 * 60_000)
  expect(loopConfig('normal', -1).windowMs).toBe(DEFAULT_LOOP.windowMs)
})

test('the loop text names severity, category, repeats and window', () => {
  const l = loopOf(run(times(5, read('a.ts'))))
  expect(l === null ? '' : loopText(l)).toMatch(/^WARNING repeated-read: Read a\.ts ×5 in \dm/)
})
