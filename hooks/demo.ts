// /afterglow demo: a scripted session over a made-up repository, for
// recording a GIF. It feeds the same bookkeeping real tool calls do.

export const DEMO_REPO: readonly string[] = [
  'package.json',
  'README.md',
  'src/ui/Button.tsx',
  'src/ui/Dialog.tsx',
  'src/ui/Header.tsx',
  'src/ui/Menu.tsx',
  'src/ui/Sidebar.tsx',
  'src/ui/Table.tsx',
  'src/ui/Tabs.tsx',
  'src/ui/Toast.tsx',
  'src/ui/Tooltip.tsx',
  'src/ui/theme.ts',
  'src/ui/tokens.ts',
  'src/ui/index.ts',
  'src/api/client.ts',
  'src/api/errors.ts',
  'src/api/routes.ts',
  'src/api/auth.ts',
  'src/api/cache.ts',
  'src/api/queue.ts',
  'src/api/retry.ts',
  'src/api/index.ts',
  'tests/ui/Button.test.tsx',
  'tests/ui/Dialog.test.tsx',
  'tests/ui/Menu.test.tsx',
  'tests/ui/Tabs.test.tsx',
  'tests/ui/Toast.test.tsx',
  'config/db.ts',
  'config/env.ts',
  'config/flags.ts',
  'config/sentry.ts',
]

export type DemoStep = { tool: string; input: Record<string, unknown>; ms: number; gap: number; isError?: boolean }

/** Step 1 of the scenario: Claude working inside src/ui and tests/ui. */
export function insideSteps(root: string): DemoStep[] {
  const f = (p: string) => `${root}/${p}`
  return [
    { tool: 'Read', input: { file_path: f('src/ui/Button.tsx') }, ms: 60, gap: 500 },
    { tool: 'Grep', input: { pattern: 'variant=', path: f('src/ui') }, ms: 140, gap: 600 },
    { tool: 'Read', input: { file_path: f('src/ui/theme.ts') }, ms: 50, gap: 450 },
    { tool: 'Read', input: { file_path: f('src/ui/tokens.ts') }, ms: 40, gap: 700 },
    { tool: 'Edit', input: { file_path: f('src/ui/Button.tsx') }, ms: 400, gap: 900 },
    { tool: 'Read', input: { file_path: f('tests/ui/Button.test.tsx') }, ms: 50, gap: 500 },
    { tool: 'Edit', input: { file_path: f('tests/ui/Button.test.tsx') }, ms: 350, gap: 800 },
    { tool: 'Bash', input: { command: 'npm test -- ui/Button', description: 'Run Button tests' }, ms: 3100, gap: 700 },
    { tool: 'Read', input: { file_path: f('src/ui/Tabs.tsx') }, ms: 60, gap: 500 },
    { tool: 'Edit', input: { file_path: f('src/ui/Tabs.tsx') }, ms: 420, gap: 900 },
    { tool: 'Edit', input: { file_path: f('src/ui/index.ts') }, ms: 300, gap: 700 },
    { tool: 'Bash', input: { command: `cd ${root} && npx eslint src/ui/Tabs.tsx --fix` }, ms: 900, gap: 600 },
    { tool: 'Bash', input: { command: 'npm test -- ui' }, ms: 2800, gap: 1500 },
  ]
}

export type DemoSink = {
  begin(c: { id: string; tool: string; input: Record<string, unknown> }): void
  end(c: { id: string; tool: string; input: Record<string, unknown>; ms: number; isError: boolean }): void
  working(isOn: boolean): void
}

/** Timers the demo runs on: `$.clock.after` in the mod, a fake in tests. */
export type After = (ms: number, fn: () => void) => { cancel(): void }

/** Plays the steps on a loop; returns its stop. */
export function startDemo(sink: DemoSink, after: After, steps: readonly DemoStep[]): () => void {
  let stopped = false
  let n = 0
  const timers = new Set<{ cancel(): void }>()
  const later = (ms: number, fn: () => void) => {
    const t = after(ms, () => {
      timers.delete(t)
      if (!stopped) fn()
    })
    timers.add(t)
  }
  const play = (i: number) => {
    const step = steps[i % steps.length]
    if (step === undefined) return
    if (i % steps.length === 0) sink.working(true)
    const c = { id: `demo-${++n}`, tool: step.tool, input: step.input }
    sink.begin(c)
    later(step.ms, () => {
      sink.end({ ...c, ms: step.ms, isError: step.isError === true })
      later(step.gap, () => play(i + 1))
    })
  }
  later(300, () => play(0))
  return () => {
    stopped = true
    for (const t of timers) t.cancel()
    timers.clear()
    sink.working(false)
  }
}
