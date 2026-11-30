// The event model: one call updates activity, files and totals together.
import { expect, test } from 'claude-code/testing'

import type { AfterglowSession } from '../types'

import { isMapMoving } from '../hooks/map'
import { ACTIVITY_CAP, beginCall, endCall, errorFingerprint, errorLine, kindOf, newSession, patchLines, upgradeSession } from '../hooks/session'

const NOW = Date.UTC(2026, 10, 28, 12)

test('calls get a kind; a shell command that runs tests is a test', () => {
  expect(kindOf('Read', {})).toBe('read')
  expect(kindOf('Grep', {})).toBe('search')
  expect(kindOf('MultiEdit', {})).toBe('edit')
  expect(kindOf('Write', {})).toBe('write')
  expect(kindOf('Bash', { command: 'npm test' })).toBe('test')
  expect(kindOf('Bash', { command: 'ls' })).toBe('bash')
  expect(kindOf('mcp__github__x', {})).toBe('other')
})

test('totals stay exact after the activity ring drops old rows', () => {
  const s = newSession(NOW)
  for (let n = 0; n < ACTIVITY_CAP + 50; n++) {
    beginCall(s, { id: `c${n}`, at: NOW + n, tool: 'Edit', input: { file_path: '/repo/a.ts' }, cwd: '/repo', agent: null })
    endCall(s, { id: `c${n}`, tool: 'Edit', at: NOW + n, ms: 1, isError: n < 10, isBlocked: n < 5 })
  }
  expect(s.activity.length).toBe(ACTIVITY_CAP)
  expect(s.totals?.calls).toBe(ACTIVITY_CAP + 50)
  expect(s.totals?.blocked).toBe(5)
  expect(s.totals?.errors).toBe(5)
  expect(s.files['a.ts']?.edits).toBe(ACTIVITY_CAP + 40)
  expect(s.files['a.ts']?.blocks).toBe(5)
})

test('a Write that creates a file is recorded as created, with the lines it added', () => {
  const s = newSession(NOW)
  beginCall(s, { id: 'w', at: NOW, tool: 'Write', input: { file_path: '/repo/new.ts' }, cwd: '/repo', agent: null })
  endCall(s, { id: 'w', tool: 'Write', at: NOW, ms: 5, isError: false, result: { type: 'create', structuredPatch: [{ lines: ['+a', '+b', ' c'] }] } })
  expect(s.files['new.ts']?.created).toBe(true)
  expect(s.totals?.linesAdded).toBe(2)
  expect(s.activity[0]?.added).toBe(2)
  expect(patchLines({ structuredPatch: [{ lines: ['-x', '+y'] }] })).toEqual({ added: 1, removed: 1 })
  expect(patchLines('nothing')).toBeNull()
})

test('a blocked shell command lights the files it was refused for', () => {
  const s = newSession(NOW)
  beginCall(s, { id: 'b', at: NOW, tool: 'Bash', input: { command: 'rm src/api/a.ts' }, cwd: '/repo', agent: null })
  expect(s.activity[0]?.files).toEqual(['src/api/a.ts'])
  endCall(s, { id: 'b', tool: 'Bash', at: NOW, ms: 0, isError: true, isBlocked: true, reason: 'outside', blockedFiles: ['src/api/a.ts'] })
  expect(s.files['src/api/a.ts']?.state).toBe('blocked')
  expect(s.activity[0]?.reason).toBe('outside')
})

test('test runs and failures are counted; errors get a fingerprint and a line', () => {
  const s = newSession(NOW)
  beginCall(s, { id: 't', at: NOW, tool: 'Bash', input: { command: 'npm test' }, cwd: '/repo', agent: null })
  endCall(s, { id: 't', tool: 'Bash', at: NOW, ms: 900, isError: true, errorText: '> jest\n\nFAIL src/a.test.ts (1.2 s)\n' })
  expect(s.totals?.testRuns).toBe(1)
  expect(s.totals?.testFailures).toBe(1)
  expect(s.activity[0]?.err).toMatch(/^[0-9a-f]{8}$/)
  expect(s.activity[0]?.errText).toBe('FAIL src/a.test.ts (1.2 s)')
})

test('equal errors match across numbers, paths and ids; different ones do not', () => {
  expect(errorFingerprint('Error at /tmp/x/a.js:12:4 after 31ms')).toBe(errorFingerprint('Error at /home/y/b.js:99:1 after 7ms'))
  expect(errorFingerprint('TypeError: x is undefined')).not.toBe(errorFingerprint('SyntaxError: unexpected token'))
  expect(errorLine('\n\nok\nError: boom\n')).toBe('Error: boom')
})

test('an end is recorded once; an unknown id is ignored', () => {
  const s = newSession(NOW)
  beginCall(s, { id: 'x', at: NOW, tool: 'Read', input: { file_path: '/repo/a.ts' }, cwd: '/repo', agent: null })
  endCall(s, { id: 'x', tool: 'Read', at: NOW, ms: 1, isError: false })
  endCall(s, { id: 'x', tool: 'Read', at: NOW, ms: 1, isError: false })
  endCall(s, { id: 'nope', tool: 'Read', at: NOW, ms: 1, isError: false })
  expect(s.files['a.ts']?.reads).toBe(1)
})

test('a session saved by 0.3 is upgraded: totals rebuilt from its rows', () => {
  const old = { startedAt: NOW, lastAt: NOW, calls: 2, files: { 'a.ts': { state: 'read', at: NOW } }, activity: [
    { id: '1', at: NOW, tool: 'Read', target: 'a.ts', file: 'a.ts', ms: 1, isError: false, isBlocked: false, agent: null },
    { id: '2', at: NOW, tool: 'Edit', target: 'b.ts', file: 'b.ts', ms: 0, isError: true, isBlocked: true, agent: null },
  ] } as AfterglowSession
  const s = upgradeSession(old)
  expect(s.totals?.calls).toBe(2)
  expect(s.totals?.blocked).toBe(1)
  expect(s.lastTouchAt).toBe(NOW)
  expect(isMapMoving(s, NOW + 100)).toBe(true)
  expect(isMapMoving(s, NOW + 10_000)).toBe(false)
})
