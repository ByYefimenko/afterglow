import { expect, mock, test } from 'claude-code/testing'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as const

const pane = (bodyColumns: number, bodyRows: number, placement: 'dock' | 'inline' = 'dock') =>
  ({
    plugin: 'afterglow',
    component: 'Pane',
    requestId: 'afterglow',
    props: {
      title: 'afterglow',
      isFocused: false,
      bodyColumns,
      placement,
      scroll: { offset: 0, bodyRows },
      view: {},
    },
  }) as const

const band = (isWorking: boolean) =>
  ({
    plugin: 'afterglow',
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking,
      maxRows: 6,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 6 },
      view: {},
    },
  }) as const

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

function engine(on: On) {
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 28, 12) })
  mock.store(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  return clock
}

test('the pane shows a real tool call in ACTIVITY, on every surface', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/ui/Button.tsx' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...pane(90, 30), surface })
    expect(await ui.find({ type: 'Text', text: /src\/ui\/Button\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ACTIVITY/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /STUB|LIVE/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('with no fence the pane says how to set one', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...pane(100, 30), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No fence · \/fence src\/ui or press f/ })).toBeDefined()
  await ui.unmount()
})

test('the band shows only while Claude works', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/ui/Button.tsx', old_string: 'a', new_string: 'b' })

  const idle = await $.ui.mount({ ...band(false), surface: 'terminal' })
  expect(await idle.find({ type: 'Text', text: /WORKING/ })).toBeUndefined()
  await idle.unmount()

  const busy = await $.ui.mount({ ...band(true), surface: 'terminal' })
  expect(await busy.find({ type: 'Text', text: /WORKING/ })).toBeDefined()
  expect(await busy.find({ type: 'Text', text: /src\/ui\/Button\.tsx/ })).toBeDefined()
  await busy.unmount()
})

test('/afterglow demo plays work inside src/ui with no real calls', async ($, on) => {
  const clock = engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ ...RUN, command: 'afterglow', args: 'demo' })
  expect(ran.text).toContain('demo running')
  await clock.advance(4000)

  const ui = await $.ui.mount({ ...pane(100, 30), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /src\/ui\// })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Quiet so far/ })).toBeUndefined()
  await ui.unmount()
  await $.command.run({ ...RUN, command: 'afterglow', args: 'stop' })
})

test('/fence refuses an edit outside its folders and lets one inside through', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const set = await $.command.run({ command: 'fence', args: 'src/ui/', ...RUN })
  expect(set.text).toContain('fence ✓ src/ui')

  const outside = await $.tool.call({ tool: 'Edit', file_path: '/repo/src/api/client.ts', old_string: 'a', new_string: 'b' })
  expect(outside.deny).toContain('src/api/client.ts')
  const inside = await $.tool.call({ tool: 'Edit', file_path: '/repo/src/ui/Button.tsx', old_string: 'a', new_string: 'b' })
  expect(inside.deny).toBeUndefined()
  const read = await $.tool.call({ tool: 'Read', file_path: '/repo/src/api/client.ts' })
  expect(read.deny).toBeUndefined()

  const ui = await $.ui.mount({ ...pane(90, 30), surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /1 blocked/ })).toBeDefined()
  await ui.unmount()

  await $.command.run({ command: 'fence', args: 'off', ...RUN })
  const free = await $.tool.call({ tool: 'Edit', file_path: '/repo/src/api/client.ts', old_string: 'a', new_string: 'b' })
  expect(free.deny).toBeUndefined()
})

test('the fence holds Bash writes and comes back in the next session', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'fence', args: 'src/ui', ...RUN })
  const sed = await $.tool.call({ tool: 'Bash', command: "sed -i '' 's/a/b/' src/api/client.ts" })
  expect(sed.deny).toContain('src/api/client.ts')
  const test = await $.tool.call({ tool: 'Bash', command: 'npm test -- ui > /dev/null' })
  expect(test.deny).toBeUndefined()

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const shown = await $.command.run({ command: 'fence', args: '', ...RUN })
  expect(shown.text).toContain('src/ui')
})
