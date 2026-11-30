// The hooks end to end, against the engine's own host: the fence refusing
// before a tool runs, the commands, the timeline, the report, /clear.
import { expect, mock, test } from 'claude-code/testing'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as const

const pane = (bodyColumns: number, bodyRows: number) =>
  ({
    plugin: 'afterglow',
    component: 'Pane',
    requestId: 'afterglow',
    props: { title: 'afterglow', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows }, view: {} },
  }) as const

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

/**
 * The engine beneath the plugin: a made-up disk where /repo/src/ui/link is a
 * symlink to /repo/src/api, and a git that reports what `status` is set to.
 */
function engine(on: On, git: { status: string } = { status: '' }, store: Record<string, unknown> = {}) {
  mock.clock(on, { now: Date.UTC(2026, 10, 28, 12) })
  mock.store(on, store)
  const ran: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('tool.call', (_, e) => {
    ran.push(String(e.tool))
    return { result: {} }
  })
  on('fs.stat', (_, e) => {
    const link = '/repo/src/ui/link'
    const path = e.path === link || e.path.startsWith(`${link}/`) ? `/repo/src/api${e.path.slice(link.length)}` : e.path
    if (!['/', '/repo', '/repo/src', '/repo/src/ui', '/repo/src/api'].includes(path)) return { deny: 'ENOENT' }
    return { value: { kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: path !== e.path, realPath: path } }
  })
  on('process.run', (_, e) => {
    if (e.argv[1] === 'status') return { value: { exitCode: 0, stdout: git.status, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    return { value: { exitCode: 0, stdout: 'src/ui/Button.tsx\nsrc/api/client.ts\ntests/a.test.ts\n.env\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return ran
}

const start = async ($: Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[0]) => {
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
}

test('a `..` in the path does not carry an edit past the fence, and the tool never runs', async ($, on) => {
  const ran = engine(on)
  await start($)
  await $.command.run({ command: 'fence', args: 'src/ui', ...RUN })
  const r = await $.tool.call({ tool: 'Edit', file_path: '/repo/src/ui/../api/client.ts', old_string: 'a', new_string: 'b' })
  expect(r.deny).toContain('src/api/client.ts')
  expect(r.deny).toContain('outside the allowed paths')
  expect(ran).toEqual([])
})

test('a symlink inside the fence that leads out of it is refused', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'fence', args: 'src/ui', ...RUN })
  const r = await $.tool.call({ tool: 'Write', file_path: '/repo/src/ui/link/evil.ts', content: 'x' })
  expect(r.deny).toContain('src/ui/link/evil.ts')
  expect(r.deny).toContain('outside the allowed paths')
  const ok = await $.tool.call({ tool: 'Write', file_path: '/repo/src/ui/fine.ts', content: 'x' })
  expect(ok.deny).toBeUndefined()
})

test('deny rules stop reads of secrets, by Read, Grep and Bash alike', async ($, on) => {
  engine(on)
  await start($)
  const set = await $.command.run({ command: 'fence', args: 'src/ui !.env*', ...RUN })
  expect(set.text).toContain('never read or written: .env*')
  expect((await $.tool.call({ tool: 'Read', file_path: '/repo/.env' })).deny).toContain('deny rule ".env*"')
  expect((await $.tool.call({ tool: 'Read', file_path: '/repo/config/.ENV.local' })).deny).toBeDefined()
  expect((await $.tool.call({ tool: 'Bash', command: 'cat .env' })).deny).toContain('.env')
  expect((await $.tool.call({ tool: 'Read', file_path: '/repo/src/api/client.ts' })).deny).toBeUndefined()
})

test('strict mode refuses shell commands afterglow cannot read; off, it lets them run', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'fence', args: 'src/ui', ...RUN })
  expect((await $.tool.call({ tool: 'Bash', command: "bash -c 'rm -rf src'" })).deny).toBeUndefined()
  await $.command.run({ command: 'fence', args: 'strict on', ...RUN })
  const r = await $.tool.call({ tool: 'Bash', command: "bash -c 'rm -rf src'" })
  expect(r.deny).toContain('strict mode')
  expect(r.deny).toContain('bash -c')
  expect((await $.tool.call({ tool: 'Bash', command: 'npm test' })).deny).toBeUndefined()
})

test('/fence why names the deciding rule; /fence allow and deny add to it', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run({ command: 'fence', args: 'src/ui', ...RUN })
  await $.command.run({ command: 'fence', args: 'allow tests', ...RUN })
  await $.command.run({ command: 'fence', args: 'deny secrets/**', ...RUN })
  const why = await $.command.run({ command: 'fence', args: 'why tests/a.test.ts', ...RUN })
  expect(why.text).toContain('allowed by "tests"')
  const shown = await $.command.run({ command: 'fence', args: '', ...RUN })
  expect(shown.text).toContain('src/ui · tests · !secrets/**')
  expect(shown.text).toContain('a seatbelt, not a sandbox')
})

test('profiles: a built-in one fits the repo; a saved one comes back', async ($, on) => {
  engine(on)
  await start($)
  const fe = await $.command.run({ command: 'fence', args: 'profile frontend', ...RUN })
  expect(fe.text).toContain('writes allowed only in: src/ui')
  expect(fe.text).toContain('.env')
  await $.command.run({ command: 'fence', args: 'src/api !.env', ...RUN })
  await $.command.run({ command: 'fence', args: 'save api', ...RUN })
  await $.command.run({ command: 'fence', args: 'off', ...RUN })
  const back = await $.command.run({ command: 'fence', args: 'profile api', ...RUN })
  expect(back.text).toContain('fence ✓ src/api · !.env')
})

test('a fence stored by 0.3 (a folder list) is read in the next session', async ($, on) => {
  engine(on, { status: '' }, { 'fence:/repo': ['src/ui'] })
  await start($)
  expect((await $.tool.call({ tool: 'Edit', file_path: '/repo/src/api/client.ts', old_string: 'a', new_string: 'b' })).deny).toBeDefined()
})

test('the timeline view shows calls, searches by file name and filters', async ($, on) => {
  engine(on)
  await start($)
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/ui/Button.tsx' })
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/api/client.ts' })
  await $.command.run({ command: 'afterglow', args: 'timeline', ...RUN })
  const ui = await $.ui.mount({ ...pane(90, 30), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /TIMELINE · all · 2 calls/ })).toBeDefined()
  await ui.input({ key: 'query', text: 'Button' })
  expect(await ui.find({ type: 'Text', text: /TIMELINE · all · 1 call/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 read · 0 edit/ })).toBeDefined()
  await ui.press({ key: 'filter' })
  expect(await ui.find({ type: 'Text', text: /TIMELINE · reads/ })).toBeDefined()
  await ui.unmount()
})

test('/afterglow report counts what was observed; git correlation keeps attribution honest', async ($, on) => {
  const git = { status: '' }
  engine(on, git)
  await start($)
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/ui/Button.tsx', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const report = await $.command.run({ command: 'afterglow', args: 'report', ...RUN })
  expect(report.text).toContain('Tool calls: 2')
  expect(report.text).toContain('Test runs: 1 (0 failed)')
  const json = JSON.parse((await $.command.run({ command: 'afterglow', args: 'report json', ...RUN })).text ?? '{}')
  expect(json.activity.filesEdited).toBe(1)
  git.status = ' M src/ui/Button.tsx\0 M package-lock.json\0'
  const g = await $.command.run({ command: 'afterglow', args: 'git', ...RUN })
  expect(g.text).toContain('Changed with an observed edit: 1 (src/ui/Button.tsx)')
  expect(g.text).toContain('no edit observed (a command, you, or another tool): 1 (package-lock.json)')
})

test('a session end keeps a report in the history; /clear starts the map over', async ($, on) => {
  engine(on)
  await start($)
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/ui/Button.tsx' })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  const h = await $.command.run({ command: 'afterglow', args: 'history', ...RUN })
  expect(h.text).toContain('1 calls')
  const r = await $.command.run({ command: 'afterglow', args: 'report', ...RUN })
  expect(r.text).toContain('Tool calls: 0')
})

test('loops are only reported unless loopNudge is on; then CRITICAL adds a note for Claude', async ($, on) => {
  engine(on)
  await start($)
  let last: { context?: readonly string[] } = {}
  for (let n = 0; n < 8; n++) last = await $.tool.call({ tool: 'Read', file_path: '/repo/src/ui/Button.tsx' })
  expect(last.context).toBeUndefined()
})

test('with loopNudge on, a CRITICAL loop adds a note to the result, and nothing is refused', { options: { loopNudge: true } }, async ($, on) => {
  engine(on)
  await start($)
  const results: { deny?: string; context?: readonly string[] }[] = []
  for (let n = 0; n < 8; n++) results.push(await $.tool.call({ tool: 'Read', file_path: '/repo/src/ui/Button.tsx' }))
  expect(results.every(r => r.deny === undefined)).toBe(true)
  expect(results[7]?.context?.[0]).toContain('afterglow: this looks like a loop (repeated-read')
})
