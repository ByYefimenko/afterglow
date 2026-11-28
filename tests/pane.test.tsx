import { expect, mock, test } from 'claude-code/testing'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as const

const PANE = {
  plugin: 'afterglow',
  component: 'Pane',
  requestId: 'afterglow',
  props: {
    title: 'afterglow',
    isFocused: false,
    bodyColumns: 90,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('the pane shows a tool call in the feed, on every surface', async ($, on) => {
  mock.clock(on, { now: Date.UTC(2026, 10, 28, 12) })
  mock.store(on)
  on('command.register', () => ({ value: { command: 'afterglow' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/app.ts' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /AFTERGLOW/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /src\/app\.ts/ })).toBeDefined()
    await ui.unmount()
  }
})

test('/afterglow demo fills the feed with no real calls', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 28, 12) })
  mock.store(on)
  on('command.register', () => ({ value: { command: 'afterglow' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ ...RUN, command: 'afterglow', args: 'demo' })
  expect(ran.text).toContain('demo running')
  await clock.advance(6000)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /demo/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Waiting for the first/ })).toBeUndefined()
  await ui.unmount()
  await $.command.run({ ...RUN, command: 'afterglow', args: 'stop' })
})
