// afterglow's state contract: every value it keeps in `$.state`.

/** The ink the mod is drawn in. */
export type AfterglowMode = 'mono' | 'amber' | 'green'

/** What Claude last did to a file: the strongest wins (blocked > edited > read). */
export type AfterglowFileState = 'read' | 'edited' | 'blocked'

export type AfterglowFile = {
  state: AfterglowFileState
  /** Epoch ms of the last touch: the flash runs from here. */
  at: number
}

/** One tool call in ACTIVITY. */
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
}

/** What one session has seen: what a reload must not lose. */
export type AfterglowSession = {
  startedAt: number
  lastAt: number
  calls: number
  activity: AfterglowCall[]
  /** Repo-relative path → what was done to it. */
  files: Record<string, AfterglowFile>
}

declare module 'claude-code' {
  interface PluginState {
    afterglow: {
      /** Bumped (throttled) whenever the drawing should redraw. */
      tick: number
      mode: AfterglowMode
      isDemo: boolean
      /** True while the main loop's turn runs. */
      isWorking: boolean
      /** Repo-relative folders edits must stay inside; empty for no fence. */
      fence: string[]
      saved: Shaped<AfterglowSession>
    }
  }
}
