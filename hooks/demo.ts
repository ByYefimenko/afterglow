// A plausible busy session made of fake events, for recording GIFs for free.

/** Where the demo's events go: the same bookkeeping real events use. */
export type DemoSink = {
  begin(c: { id: string; tool: string; input: Record<string, unknown>; agent: string | null }): void
  end(c: { id: string; tool: string; input: Record<string, unknown>; agent: string | null; ms: number; isError: boolean }): void
  usage(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }, agent: string | null): void
  agentStart(a: { id: string; name: string }): void
  agentEnd(id: string): void
}

export type Rng = () => number

/** A small seeded generator, so a test can replay a demo. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length)] as T

/** Log-normal-ish duration around `median` ms. */
function duration(rng: Rng, median: number): number {
  const z = Math.sqrt(-2 * Math.log(Math.max(1e-9, rng()))) * Math.cos(2 * Math.PI * rng())
  return Math.max(4, Math.round(median * Math.exp(z * 0.7)))
}

const DIRS: Record<string, string[]> = {
  'src/components': ['Button.tsx', 'Dialog.tsx', 'Header.tsx', 'Sidebar.tsx', 'Table.tsx', 'Toast.tsx', 'Tooltip.tsx', 'Avatar.tsx', 'Card.tsx', 'Chart.tsx', 'Menu.tsx', 'Tabs.tsx'],
  'src/lib': ['api.ts', 'auth.ts', 'cache.ts', 'date.ts', 'env.ts', 'format.ts', 'queue.ts', 'retry.ts'],
  'src/routes': ['index.tsx', 'login.tsx', 'settings.tsx', 'billing.tsx', 'emails.tsx', 'domains.tsx'],
  'src/server': ['db.ts', 'handlers.ts', 'jobs.ts', 'mailer.ts', 'webhooks.ts', 'rate-limit.ts'],
  'packages/sdk/src': ['client.ts', 'errors.ts', 'index.ts', 'types.ts', 'emails.ts', 'domains.ts'],
  'packages/ui/src': ['theme.ts', 'tokens.ts', 'grid.tsx', 'dots.tsx', 'meter.tsx'],
  tests: ['api.test.ts', 'auth.test.ts', 'queue.test.ts', 'format.test.ts', 'webhooks.test.ts'],
  docs: ['getting-started.md', 'api.md', 'webhooks.md', 'faq.md'],
  '.': ['package.json', 'README.md', 'tsconfig.json', '.gitignore'],
}

/** A made-up repository, for a demo run where git has no answer. */
export function fakeRepo(): string[] {
  const out: string[] = []
  for (const [dir, files] of Object.entries(DIRS)) {
    for (const f of files) out.push(dir === '.' ? f : `${dir}/${f}`)
  }
  return out
}

const COMMANDS = [
  'pnpm test --filter sdk', 'git status', 'git diff --stat', 'pnpm lint', 'pnpm typecheck',
  'rg -n "retryAfter" src', 'node scripts/seed.js', 'pnpm build', 'git log --oneline -n 20', 'ls -la src/lib',
]
const PATTERNS = ['retryAfter', 'useToast', 'RateLimit', 'TODO', 'export function', 'webhook', 'idempotency']
const GLOBS = ['src/**/*.tsx', '**/*.test.ts', 'packages/*/src/*.ts', 'docs/*.md']
const MCP = ['mcp__github__search_issues', 'mcp__linear__get_issue', 'mcp__postgres__query', 'mcp__sentry__list_events']
const AGENTS = ['explore-auth', 'review-diff', 'write-tests', 'trace-queue', 'docs-pass']

type Plan = { tool: string; input: Record<string, unknown>; median: number }

export function planCall(rng: Rng, files: readonly string[], root: string): Plan {
  const file = () => `${root}/${pick(rng, files)}`
  const r = rng()
  if (r < 0.34) return { tool: 'Read', input: { file_path: file() }, median: 18 }
  if (r < 0.46) return { tool: 'Grep', input: { pattern: pick(rng, PATTERNS), path: root }, median: 90 }
  if (r < 0.52) return { tool: 'Glob', input: { pattern: pick(rng, GLOBS) }, median: 40 }
  if (r < 0.7) {
    const n = 1 + Math.floor(rng() * 6)
    const old = Array.from({ length: n }, (_, i) => `old ${i}`).join('\n')
    const neu = Array.from({ length: n + Math.floor(rng() * 9) }, (_, i) => `new ${i}`).join('\n')
    return { tool: 'Edit', input: { file_path: file(), old_string: old, new_string: neu }, median: 35 }
  }
  if (r < 0.74) {
    const lines = Array.from({ length: 10 + Math.floor(rng() * 80) }, () => 'x').join('\n')
    return { tool: 'Write', input: { file_path: file(), content: lines }, median: 30 }
  }
  if (r < 0.9) return { tool: 'Bash', input: { command: pick(rng, COMMANDS) }, median: 1400 }
  if (r < 0.97) return { tool: pick(rng, MCP), input: { query: pick(rng, PATTERNS) }, median: 600 }
  return { tool: 'WebFetch', input: { url: 'https://example.com/docs/rate-limits' }, median: 900 }
}

/** Timers the demo runs on: `$.clock.after` in the plugin, a fake in tests. */
export type After = (ms: number, fn: () => void) => { cancel(): void }

/** Starts the demo; returns its stop. */
export function startDemo(sink: DemoSink, after: After, files: readonly string[], root: string, rng: Rng = Math.random): () => void {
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
  const agents: string[] = []
  const list = files.length > 0 ? files : fakeRepo()

  const call = (agent: string | null) => {
    const plan = planCall(rng, list, root)
    const id = `demo-${++n}`
    const c = { id, tool: plan.tool, input: plan.input, agent }
    sink.begin(c)
    later(duration(rng, plan.median), () => sink.end({ ...c, ms: duration(rng, plan.median), isError: rng() < 0.03 }))
  }

  const loop = () => {
    // Bursts: several calls close together, then a pause to "think".
    const burst = 1 + Math.floor(rng() * 4)
    for (let i = 0; i < burst; i++) later(i * (60 + rng() * 220), () => call(agents.length > 0 && rng() < 0.35 ? pick(rng, agents) : null))
    later(300 + rng() * 900, loop)
  }

  const tokens = () => {
    const agent = agents.length > 0 && rng() < 0.4 ? pick(rng, agents) : null
    sink.usage({
      input_tokens: Math.round(200 + rng() * 2400),
      output_tokens: Math.round(120 + rng() * 1600),
      cache_read_input_tokens: Math.round(30000 + rng() * 60000),
      cache_creation_input_tokens: Math.round(rng() * 6000),
    }, agent)
    later(700 + rng() * 1600, tokens)
  }

  const spawn = () => {
    if (agents.length < 4) {
      const id = `demo-agent-${++n}`
      agents.push(id)
      sink.agentStart({ id, name: pick(rng, AGENTS) })
      later(12000 + rng() * 30000, () => {
        agents.splice(agents.indexOf(id), 1)
        sink.agentEnd(id)
      })
    }
    later(5000 + rng() * 14000, spawn)
  }

  later(50, loop)
  later(200, tokens)
  later(1500, spawn)

  return () => {
    stopped = true
    for (const t of timers) t.cancel()
    timers.clear()
  }
}
