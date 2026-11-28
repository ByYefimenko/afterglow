// The loop signal and the fence's reading of shell commands: pure, so
// driven directly.
import { expect, test } from 'claude-code/testing'

import { bandLine, frame } from '../hooks/frame'
import { DEMO_REPO } from '../hooks/demo'
import { loopOf } from '../hooks/loop'
import { bashWrites, beginCall, editedFolders, endCall, isFileInside, newSession, parseFence } from '../hooks/session'
import { lineWidth } from '../hooks/text'

const NOW = Date.UTC(2026, 10, 28, 12)

function run(calls: [string, Record<string, unknown>, boolean?][]) {
  const s = newSession(NOW - 60_000)
  calls.forEach(([tool, input, isError], n) => {
    const at = NOW - 30_000 + n * 1000
    beginCall(s, { id: `c${n}`, at, tool, input, cwd: '/repo', agent: null })
    endCall(s, { id: `c${n}`, tool, at, ms: 100, isError: isError === true })
  })
  return s
}

const read = (f: string): [string, Record<string, unknown>] => ['Read', { file_path: `/repo/${f}` }]
const bash = (command: string, isError = false): [string, Record<string, unknown>, boolean] => ['Bash', { command }, isError]
const edit = (f: string): [string, Record<string, unknown>] => ['Edit', { file_path: `/repo/${f}` }]

test('the same file read three times is a loop', () => {
  const loop = loopOf(run([read('a.ts'), read('b.ts'), read('a.ts'), edit('b.ts'), read('a.ts')]))
  expect(loop?.tool).toBe('Read')
  expect(loop?.target).toBe('a.ts')
  expect(loop?.count).toBe(3)
})

test('honest work is not a loop: edits and test runs between them', () => {
  const s = run([edit('a.ts'), bash('npm test'), edit('a.ts'), bash('npm test'), edit('b.ts'), bash('npm test')])
  expect(loopOf(s)).toBeNull()
})

test('a command failing the same way three times is a loop, passing it needs five', () => {
  expect(loopOf(run([bash('npm test', true), edit('a.ts'), bash('npm test', true), edit('a.ts'), bash('npm test', true)]))?.count).toBe(3)
  expect(loopOf(run([bash('npm test'), edit('a.ts'), bash('npm test'), edit('b.ts'), bash('npm test')]))).toBeNull()
})

test('a loop Claude has moved on from fades', () => {
  const s = run([read('a.ts'), read('a.ts'), read('a.ts'), edit('b.ts'), edit('c.ts'), edit('d.ts'), edit('e.ts')])
  expect(loopOf(s)).toBeNull()
})

test('a loop keeps its key while it goes on, so it is toasted once', () => {
  const a = loopOf(run([read('a.ts'), read('a.ts'), read('a.ts')]))
  const b = loopOf(run([read('a.ts'), read('a.ts'), read('a.ts'), read('a.ts')]))
  expect(a?.key).toBe(b?.key ?? '')
})

test('the pane and the band show the loop, and the band stays in its width', () => {
  const s = run([read('src/ui/Button.tsx'), read('src/ui/Button.tsx'), read('src/ui/Button.tsx')])
  const loop = loopOf(s)
  const f = frame({ session: s, repo: DEMO_REPO, fence: [], loop, now: NOW, columns: 90, rows: 30, placement: 'dock', isWorking: true, isDemo: false, mode: 'mono', usage: {}, model: '' })
  const head = f.blocks[0]
  expect(head?.kind === 'header' ? head.after.map(x => x.t).join('') : '').toContain('↻ loop ×3')
  for (const columns of [30, 60, 120]) {
    const line = bandLine({ session: s, fence: ['src/ui'], loop }, columns)
    expect(lineWidth(line)).toBeLessThanOrEqual(columns)
    expect(line.map(x => x.t).join('')).toContain('↻ loop')
  }
})

test('the fence reads the files a shell command plainly writes', () => {
  const w = (c: string) => bashWrites(c, '/repo').sort()
  expect(w('echo hi > src/api/x.ts')).toEqual(['src/api/x.ts'])
  expect(w('cat a >> /repo/notes.md 2>/dev/null')).toEqual(['notes.md'])
  expect(w("sed -i '' 's/a/b/' src/api/client.ts src/ui/Button.tsx")).toEqual(['src/api/client.ts', 'src/ui/Button.tsx'])
  expect(w("perl -pi -e 's/a/b/' src/api/client.ts")).toEqual(['src/api/client.ts'])
  expect(w('npm test 2>&1 | tee build.log')).toEqual(['build.log'])
  expect(w('rm -rf src/api && mv a.ts b.ts')).toEqual(['a.ts', 'b.ts', 'src/api'])
  expect(w('cp src/ui/a.ts src/api/a.ts')).toEqual(['src/api/a.ts'])
  expect(w('cd src && touch api/new.ts')).toEqual(['src/api/new.ts'])
})

test('reading commands and paths outside the repo are not writes', () => {
  const w = (c: string) => bashWrites(c, '/repo')
  expect(w('cat src/api/x.ts | grep foo')).toEqual([])
  expect(w('npm test -- ui > /dev/null 2>&1')).toEqual([])
  expect(w('echo x > /tmp/out.txt && rm ../other/file')).toEqual([])
  expect(w('git diff --stat')).toEqual([])
  expect(w('ls -la >&2')).toEqual([])
})

test('fence paths: parsed repo-relative, matched by folder, not by prefix', () => {
  expect(parseFence('src/ui/ ./tests/ui /repo/docs .. . /etc', '/repo')).toEqual(['src/ui', 'tests/ui', 'docs'])
  expect(isFileInside('src/ui/Button.tsx', ['src/ui'])).toBe(true)
  expect(isFileInside('src/ui-kit/Button.tsx', ['src/ui'])).toBe(false)
  expect(isFileInside('anything', [])).toBe(true)
})

test('f fences to the folders edited so far', () => {
  const s = run([read('config/db.ts'), edit('src/ui/Button.tsx'), edit('tests/ui/Button.test.tsx'), edit('src/ui/Tabs.tsx')])
  expect(editedFolders(s)).toEqual(['src/ui', 'tests/ui'])
})
