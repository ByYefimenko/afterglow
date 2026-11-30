// Large repositories and long sessions stay cheap. Bounds are generous: they
// catch an accidental O(n²) or a lost memo, not a slow machine.
import { expect, test } from 'claude-code/testing'

import { frame } from '../hooks/frame'
import { loopOf } from '../hooks/loop'
import { cachedTree, isMapMoving } from '../hooks/map'
import { ACTIVITY_CAP, beginCall, endCall, newSession } from '../hooks/session'
import { timeline } from '../hooks/timeline'

const NOW = Date.UTC(2026, 10, 28, 12)
const BIG = Array.from({ length: 50_000 }, (_, n) => `pkg${n % 40}/mod${n % 300}/file${n}.ts`)

test('a 50,000-file repository is sorted once; later frames reuse the tree', () => {
  const s = newSession(NOW)
  const a = cachedTree(BIG, s.files)
  const t0 = Date.now()
  const b = cachedTree(BIG, s.files)
  const ms = Date.now() - t0
  expect(b === a).toBe(true)
  expect(ms).toBeLessThan(50)
  // A newly touched file rebuilds it, once.
  s.files['pkg1/mod1/new.ts'] = { state: 'edited', at: NOW }
  expect(cachedTree(BIG, s.files) === a).toBe(false)
})

test('a frame of a 50,000-file repository draws well under a frame budget once warm', () => {
  const s = newSession(NOW)
  const input = { session: s, repo: BIG, fence: [], now: NOW, columns: 100, rows: 40, placement: 'dock' as const, isWorking: true, mode: 'mono' as const, usage: {}, model: '' }
  frame(input)
  const t0 = Date.now()
  for (let n = 0; n < 5; n++) frame(input)
  expect((Date.now() - t0) / 5).toBeLessThan(250)
})

test('a long session stays bounded, and the loop signal and timeline stay fast on a full ring', () => {
  const s = newSession(NOW)
  for (let n = 0; n < 5000; n++) {
    const tool = n % 3 === 0 ? 'Bash' : n % 3 === 1 ? 'Read' : 'Edit'
    const input = tool === 'Bash' ? { command: `npm test -- ${n % 7}` } : { file_path: `/repo/src/f${n % 50}.ts` }
    beginCall(s, { id: `c${n}`, at: NOW + n * 100, tool, input, cwd: '/repo', agent: null })
    endCall(s, { id: `c${n}`, tool, at: NOW + n * 100, ms: 5, isError: n % 11 === 0, errorText: n % 11 === 0 ? `Error ${n}` : undefined })
  }
  expect(s.activity.length).toBe(ACTIVITY_CAP)
  expect(s.totals?.calls).toBe(5000)
  const t0 = Date.now()
  for (let n = 0; n < 20; n++) {
    loopOf(s)
    timeline(s, 'all', 'f1')
    isMapMoving(s, NOW)
  }
  expect((Date.now() - t0) / 20).toBeLessThan(25)
})
