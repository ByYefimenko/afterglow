// afterglow's state contract: every value it keeps in `$.state`.

/** The phosphor the dashboard is drawn in. */
export type AfterglowMode = 'mono' | 'amber' | 'green'

/** One tool call in the live feed. */
export type AfterglowFeedRow = {
  id: string
  /** Epoch ms the call started. */
  at: number
  tool: string
  /** A file, a pattern or a command, already shortened for display. */
  target: string
  /** Wall-clock duration, null while it runs. */
  ms: number | null
  isError: boolean
  /** The subagent that made the call, null for the main loop. */
  agent: string | null
}

/** The running totals the counters tick towards. */
export type AfterglowCounters = {
  tokIn: number
  tokOut: number
  tokCache: number
  tools: number
  mcp: number
  files: number
  add: number
  del: number
}

/** A subagent as the orbit view draws it. */
export type AfterglowAgent = {
  id: string
  name: string
  tokens: number
  startedAt: number
  endedAt: number | null
}

/** Tokens in one minute of the session. */
export type AfterglowMinute = { t: number; tok: number; tools: number }

/** One recorded session: what a reload must not lose. */
export type AfterglowSession = {
  startedAt: number
  lastAt: number
  feed: AfterglowFeedRow[]
  counters: AfterglowCounters
  /** Files Claude edited or wrote (repo-relative). */
  touched: string[]
  /** Files Claude read or searched (repo-relative). */
  seen: string[]
  /** Last durations per tool, newest last. */
  latency: Record<string, number[]>
  agents: AfterglowAgent[]
  minutes: AfterglowMinute[]
}

declare module 'claude-code' {
  interface PluginState {
    afterglow: {
      /** Bumped (throttled) whenever the dashboard should redraw. */
      tick: number
      mode: AfterglowMode
      isBandOn: boolean
      isDemo: boolean
      saved: Shaped<AfterglowSession>
    }
  }
}
