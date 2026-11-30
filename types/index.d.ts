// afterglow's state contract: every value it keeps in `$.state`.
//
// One event store feeds every view: each tool call is an `AfterglowCall`
// in `activity` (a bounded ring), and the same call updates `files` (per
// file) and `totals` (exact counts that outlive the ring). MAP, ACTIVITY,
// the timeline, the loop signal and the session report all read these.

/** The ink the mod is drawn in. */
export type AfterglowMode = 'mono' | 'amber' | 'green'

/** What Claude last did to a file: the strongest wins (blocked > edited > read). */
export type AfterglowFileState = 'read' | 'edited' | 'blocked'

/** What a call is, for filtering and counting. */
export type AfterglowKind = 'read' | 'search' | 'edit' | 'write' | 'bash' | 'test' | 'web' | 'agent' | 'other'

export type AfterglowFile = {
  state: AfterglowFileState
  /** Epoch ms of the last touch: the flash runs from here. */
  at: number
  /** Successful reads, edits (Edit/Write/MultiEdit/NotebookEdit) and blocked calls. 0.4+. */
  reads?: number
  edits?: number
  blocks?: number
  /** True when a Write reported creating the file. 0.4+. */
  created?: boolean
}

/** One tool call: the one event every view is drawn from. */
export type AfterglowCall = {
  id: string
  /** Epoch ms the call started. */
  at: number
  tool: string
  /** A repo-relative file, a command or a pattern, as typed. */
  target: string
  /** The repo-relative file it reads or writes, null for none. */
  file: string | null
  /** Wall-clock duration, null while it runs. */
  ms: number | null
  isError: boolean
  isBlocked: boolean
  /** The subagent that made the call, null for the main loop. */
  agent: string | null
  /** 0.4+: the kind of call. */
  kind?: AfterglowKind
  /** 0.4+: repo files a shell command plainly writes (or was refused for). */
  files?: string[]
  /** 0.4+: why the fence refused it. */
  reason?: string
  /** 0.4+: a fingerprint of the error text, equal for equal errors. */
  err?: string
  /** 0.4+: the error's first line, short. */
  errText?: string
  /** 0.4+: lines added and removed, as the Edit/Write tool reported them. */
  added?: number
  removed?: number
}

/** Exact counts for the whole session, kept when the activity ring drops old rows. */
export type AfterglowTotals = {
  calls: number
  byKind: Partial<Record<AfterglowKind, number>>
  errors: number
  blocked: number
  testRuns: number
  testFailures: number
  linesAdded: number
  linesRemoved: number
  /** Loop warnings raised, by severity. */
  loops: { info: number; warning: number; critical: number }
  /** Calls the fence judged and let through. 0.4+. */
  fencePassed?: number
}

/** A loop warning as the session report keeps it. */
export type AfterglowLoopRecord = {
  at: number
  category: string
  severity: 'info' | 'warning' | 'critical'
  tool: string
  target: string
  count: number
}

/** What one session has seen: what a reload must not lose. */
export type AfterglowSession = {
  startedAt: number
  lastAt: number
  calls: number
  activity: AfterglowCall[]
  /** Repo-relative path → what was done to it. */
  files: Record<string, AfterglowFile>
  /** 0.4+ */
  totals?: AfterglowTotals
  /** 0.4+: the newest file touch, so the map knows if anything still flashes. */
  lastTouchAt?: number
  /** 0.4+: loop warnings raised, newest last, bounded. */
  loops?: AfterglowLoopRecord[]
  /** 0.4+: `git status` when the session started (path → XY code), bounded; null when git gave none. */
  gitBase?: Record<string, string> | null
}

/** The fence's rules, as afterglow keeps them in state. */
export type AfterglowRules = {
  allow: string[]
  deny: string[]
  strict: boolean
}

/** Which view the pane shows. */
export type AfterglowView = 'map' | 'timeline' | 'report'

/** The timeline's filter. */
export type AfterglowFilter = 'all' | 'reads' | 'edits' | 'shell' | 'errors' | 'blocked'

declare module 'claude-code' {
  interface PluginState {
    afterglow: {
      /** Bumped (throttled) whenever the drawing should redraw. */
      tick: number
      mode: AfterglowMode
      /** True while the main loop's turn runs. */
      isWorking: boolean
      /** Repo-relative paths writes must stay inside; empty for none (the allow rules). */
      fence: string[]
      /** 0.4+: the whole fence: allow, deny, strict. */
      rules: AfterglowRules
      saved: Shaped<AfterglowSession>
      /** 0.4+: the pane's view, the timeline's filter and search. */
      view: AfterglowView
      filter: AfterglowFilter
      query: string
    }
  }
}
