// The design system's promises, checked on the pure frame: nothing runs past
// bodyColumns, every row of the body is used, the free rows stay with the map.
import { expect, test } from 'claude-code/testing'

import type { AfterglowSession } from '../types'

import { FIXTURE_REPO } from './fixture'
import { activityLine, bandLine, blockRows, blockWidth, exampleFolder, frame, prettyModel, statusText } from '../hooks/frame'
import type { Block, FrameInput } from '../hooks/frame'
import { buildTree, planMap, perDot, ROOT_LABEL } from '../hooks/map'
import { beginCall, endCall, newSession, summarizeCommand, targetOf, tidy } from '../hooks/session'
import { fmtInt, lineWidth, middle } from '../hooks/text'
import { MARK, markColors, MOTION, PALETTES } from '../hooks/tokens'

const NOW = Date.UTC(2026, 10, 28, 12)

function busy(): AfterglowSession {
  const s = newSession(NOW - 761_000)
  const calls: [string, Record<string, unknown>, number][] = [
    ['Read', { file_path: '/demo/src/ui/Button.tsx' }, 60],
    ['Edit', { file_path: '/demo/src/ui/Button.tsx' }, 400],
    ['Bash', { command: 'npm test -- a very long command line that must be cut somewhere in the middle' }, 3100],
    ['Edit', { file_path: '/demo/src/ui/some/really/deeply/nested/folder/structure/Component.tsx' }, 300],
    ['mcp__github__search_issues', { query: 'flaky' }, 900],
  ]
  calls.forEach(([tool, input, ms], n) => {
    const at = NOW - 20_000 + n * 1000
    beginCall(s, { id: `c${n}`, at, tool, input, cwd: '/demo', agent: null })
    endCall(s, { id: `c${n}`, tool, at, ms, isError: false })
  })
  return s
}

const input = (columns: number, rows: number, over: Partial<FrameInput> = {}): FrameInput => ({
  session: busy(),
  repo: FIXTURE_REPO,
  fence: [],
  now: NOW,
  columns,
  rows,
  placement: 'dock',
  isWorking: true,
 
  mode: 'mono',
  usage: { ctx: 61, usd: 0.32, fiveHour: 42 },
  model: 'claude-opus-5-5',
  ...over,
})

const textOf = (b: Block) => (b.kind === 'line' ? b.line.map(s => s.t).join('') : b.kind === 'map' ? Array.from({ length: b.layout.rows }, (_, y) => b.cells.row(y)).join('\n') : '')
const ruleAt = (blocks: Block[], name: string) => blocks.findIndex(b => b.kind === 'line' && textOf(b).startsWith(`── ${name}`))

for (const columns of [40, 64, 100]) {
  for (const rows of [16, 30, 60]) {
    test(`a ${columns}×${rows} pane fits and fills, with no hole above SESSION`, () => {
      const f = frame(input(columns, rows))
      expect(f.shape).toBe(columns >= 64 ? 'wide' : 'narrow')
      for (const b of f.blocks) expect(blockWidth(b)).toBeLessThanOrEqual(columns)
      expect(f.blocks.reduce((n, b) => n + blockRows(b), 0)).toBe(rows)
      // The row right above SESSION is a call, never a blank.
      const above = f.blocks[ruleAt(f.blocks, 'SESSION') - 1]
      expect(above !== undefined && above.kind === 'line' && above.line.length > 0).toBe(true)
      // Sections are never empty: the line after each rule has content.
      f.blocks.forEach((b, n) => {
        if (b.kind === 'line' && textOf(b).startsWith('── ')) {
          const after = f.blocks[n + 1]
          expect(after === undefined || after.kind !== 'line' || after.line.length > 0).toBe(true)
        }
      })
    })
  }

  test(`a ${columns}-column inline pane is compact: header, fence, last call`, () => {
    const f = frame(input(columns, 40, { placement: 'inline' }))
    expect(f.shape).toBe('compact')
    expect(f.blocks.length).toBe(3)
    for (const b of f.blocks) expect(blockWidth(b)).toBeLessThanOrEqual(columns)
  })

  test(`the band fits ${columns} columns`, () => {
    expect(lineWidth(bandLine({ session: busy(), fence: [] }, columns))).toBeLessThanOrEqual(columns)
  })
}

test('an empty session speaks English and still fills the pane', () => {
  const f = frame(input(64, 24, { session: newSession(NOW), repo: [] }))
  expect(f.blocks.reduce((n, b) => n + blockRows(b), 0)).toBe(24)
  const text = f.blocks.map(textOf).join('\n')
  expect(text).toContain('No fence · /fence or press f')
  expect(text).toContain('Map is empty')
  expect(text).toContain('Quiet so far')
  expect(/[А-Яа-яЁё]/.test(text)).toBe(false)
})

test('with room, the map shows two levels and a large dot per file; the root is ./ (root)', () => {
  const f = frame(input(100, 60))
  expect(f.map?.depth).toBe(2)
  expect(f.map?.step).toBe(2)
  const map = f.blocks.find(b => b.kind === 'map')
  const rows = map === undefined ? '' : textOf(map)
  expect(rows).toContain(ROOT_LABEL)
  expect(rows).toContain('src/')
  expect(rows).toContain('  ui')
  expect(rows).toContain('● ● ●')
})

test('with little room, the map folds to one level', () => {
  const layout = planMap(buildTree(FIXTURE_REPO, {}), {}, 4, 64, [])
  expect(layout.depth).toBe(1)
  expect(layout.rows).toBeLessThanOrEqual(4)
})

test('spare rows become air between top folders, never a hole above SESSION', () => {
  const f = frame(input(64, 24))
  const map = f.blocks.find(b => b.kind === 'map')
  expect(map !== undefined && map.kind === 'map' && map.layout.entries.some(e => e.label === '' && !('more' in e) && e.dots.length === 0 && e.key === '')).toBe(true)
  expect(f.blocks.reduce((n, b) => n + blockRows(b), 0)).toBe(24)
})

test('free rows go to the map: ACTIVITY ends right above SESSION', () => {
  const s = newSession(NOW)
  beginCall(s, { id: 'a', at: NOW, tool: 'Read', input: { file_path: '/demo/src/ui/Button.tsx' }, cwd: '/demo', agent: null })
  const f = frame(input(64, 60, { session: s }))
  const act = ruleAt(f.blocks, 'ACTIVITY')
  expect(ruleAt(f.blocks, 'SESSION')).toBe(act + 2)
})

test('too many folders keep the busiest and count the rest', () => {
  const repo = Array.from({ length: 30 }, (_, n) => `pkg${String(n).padStart(2, '0')}/x/file.ts`)
  const touched = { 'pkg29/x/file.ts': { state: 'edited' as const, at: NOW } }
  const layout = planMap(buildTree(repo, touched), touched, 5, 80, [])
  expect(layout.rows).toBe(5)
  expect(layout.entries.some(e => e.label === 'pkg29/')).toBe(true)
  expect(layout.entries[4]?.label).toBe('+26 more')
})

test('a big folder groups files into dots', () => {
  expect(perDot(10, 20)).toBe(1)
  expect(perDot(1000, 50)).toBe(20)
})

test('ACTIVITY: the tool column is gray, the target is the main ink', () => {
  const r = busy().activity[0]!
  const line = activityLine(r, 60, 'wide')
  expect(line.find(s => s.t.startsWith('Read'))?.tone).toBe('label')
  expect(line.find(s => s.t.includes('Button.tsx'))?.tone).toBe('text')
})

test('Bash shows its description, else its first command and file', () => {
  expect(targetOf('Bash', { command: 'npm test', description: 'Run the tests' }, '/repo')).toBe('Run the tests')
  expect(summarizeCommand('cd /repo && sed -n 1,20p hooks/frame.ts | head')).toBe('sed frame.ts')
  expect(summarizeCommand('npx eslint src/ui/Tabs.tsx --fix')).toBe('eslint Tabs.tsx')
  expect(summarizeCommand('git diff --stat')).toBe('git diff --stat')
  expect(summarizeCommand('FOO=1 npm test -- ui/Button')).toBe('npm test -- ui/Button')
})

test('paths: temporary ones hidden, home as ~, the repo root dropped', () => {
  const p = { cwd: '/Users/me/work/app', home: '/Users/me', tmp: '/var/folders/wd/abc/T/' }
  expect(tidy('cat /private/tmp/claude-501/x/scratchpad/notes.md', p)).toBe('cat tmp/notes.md')
  expect(tidy('ls /var/folders/wd/abc/T/TemporaryItems/shot.png', p)).toBe('ls tmp/shot.png')
  expect(tidy('cat /Users/me/.zshrc', p)).toBe('cat ~/.zshrc')
  expect(tidy('cat /Users/me/work/app/src/a.ts', p)).toBe('cat src/a.ts')
  expect(targetOf('Read', { file_path: '/Users/me/notes/todo.md' }, p)).toBe('~/notes/todo.md')
})

test('long paths are cut in the middle', () => {
  const cut = middle('src/components/forms/inputs/DateRangePicker.tsx', 24)
  expect(cut.length).toBe(24)
  expect(cut).toContain('…')
  expect(cut.endsWith('Picker.tsx')).toBe(true)
  expect(cut.startsWith('src/')).toBe(true)
})

test('numbers carry thousands separators', () => {
  expect(fmtInt(1204)).toBe('1,204')
  expect(fmtInt(1234567)).toBe('1,234,567')
})

test('the status line leaves the mod name to Claude Code and spells the model', () => {
  expect(statusText([], 'claude-opus-5-5', 61)).toBe('fence off │ Opus 5.5 · ctx 61%')
  expect(statusText(['src/ui'], 'claude-opus-5-5[1m]', undefined)).toBe('fence src/ui │ Opus 5.5')
  expect(prettyModel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(prettyModel('Opus 5.5')).toBe('Opus 5.5')
})

test('modes change the accent only: names and captions stay gray', () => {
  for (const m of ['amber', 'green'] as const) {
    expect(PALETTES[m].hex.text).toBe('#e8e8e8')
    expect(PALETTES[m].hex.label).toBe('#9b9b9b')
    expect(PALETTES[m].hex.accent).not.toBe(PALETTES.mono.hex.accent)
  }
  expect(PALETTES.mono.hex.text).toBe('#e8e8e8')
  expect(PALETTES.mono.hex.quiet).toBe('#5a5a5a')
})

test('the wordmark fades #F2F2F2 → #3C3C3C, stands still idle, glows under 15 fps', () => {
  const idle = markColors(NOW, false, 0xffffff)
  expect(idle[0]).toBe(MARK.from)
  expect(idle[idle.length - 1]).toBe(MARK.to)
  expect(markColors(NOW + 777, false, 0xffffff)).toEqual(idle)
  const lit = markColors(Math.round(MOTION.glowMs / 2), true, 0xffffff)
  expect(lit.some((c, i) => c !== idle[i])).toBe(true)
  expect(1000 / (MOTION.frameMs * MOTION.markEvery)).toBeLessThanOrEqual(15)
})

test('the fence hint names a real folder of the repo, the biggest one', () => {
  expect(exampleFolder(FIXTURE_REPO)).toBe('src')
  expect(exampleFolder(['README.md', '.github/ci.yml', 'hooks/a.ts', 'hooks/b.ts', 'tests/a.ts'])).toBe('hooks')
  expect(exampleFolder(['README.md'])).toBeNull()
})

for (const view of ['timeline', 'report'] as const) {
  for (const columns of [40, 64, 100]) {
    for (const rows of [16, 30]) {
      test(`the ${view} view fits ${columns}×${rows} and fills it`, () => {
        const report = ['# t', '## Activity', '- Tool calls: 5', '- Files read: 1 · edited: 2', '## Fence', '- No fence was set.', ...Array.from({ length: 40 }, (_, n) => `- line ${n}`)]
        const f = frame(input(columns, rows, { view, query: view === 'timeline' ? 'Button' : '', report }))
        for (const b of f.blocks) expect(blockWidth(b)).toBeLessThanOrEqual(columns)
        expect(f.blocks.reduce((n, b) => n + blockRows(b), 0)).toBe(rows)
      })
    }
  }
}

test('the timeline folds repeats and marks failures and refusals', () => {
  const s = newSession(NOW)
  const call = (n: number, tool: string, input: Record<string, unknown>, o: { isError?: boolean; isBlocked?: boolean } = {}) => {
    beginCall(s, { id: `t${n}`, at: NOW + n * 1000, tool, input, cwd: '/demo', agent: null })
    endCall(s, { id: `t${n}`, tool, at: NOW + n * 1000, ms: 10, isError: o.isError === true || o.isBlocked === true, isBlocked: o.isBlocked, errorText: o.isError ? 'Error: boom' : undefined })
  }
  call(0, 'Read', { file_path: '/demo/a.ts' })
  call(1, 'Read', { file_path: '/demo/a.ts' })
  call(2, 'Bash', { command: 'make' }, { isError: true })
  call(3, 'Edit', { file_path: '/demo/b.ts' }, { isBlocked: true })
  const f = frame(input(100, 20, { session: s, view: 'timeline' }))
  const text = f.blocks.map(textOf).join('\n')
  expect(text).toContain('a.ts')
  expect(text).toContain('×2')
  expect(text).toContain('! Bash')
  expect(text).toContain('Error: boom')
  expect(text).toContain('✕ fence')
})
