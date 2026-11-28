// The loop signal: Claude going around in circles, read from ACTIVITY alone.
// Pure, so the tests drive it directly.
import type { AfterglowCall, AfterglowSession } from '../types'

/** How many of the latest calls the signal looks at. */
export const LOOP_WINDOW = 15
/** The repeat must be this fresh: its last time among the latest few calls. */
export const LOOP_FRESH = 4

export type Loop = {
  tool: string
  target: string
  /** How many times the same call ran inside the window. */
  count: number
  /** The `id` of the call that tipped it: a new loop has a new one. */
  key: string
}

/**
 * How many repeats make a loop for a call. Edits and test runs repeat in
 * honest work, so they need more; a command failing the same way again and
 * again, or the same file read over and over, needs less.
 */
function threshold(r: AfterglowCall, failures: number): number {
  if (r.isBlocked) return 3
  switch (r.tool) {
    case 'Read':
    case 'Grep':
    case 'Glob':
    case 'LS':
    case 'WebFetch':
    case 'WebSearch':
      return 3
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 5
    case 'Bash':
      return failures >= 3 ? 3 : 5
    default:
      return 4
  }
}

const sig = (r: AfterglowCall) => `${r.tool}\u0000${r.target}`

/** The strongest loop in the latest calls of the main loop, or null. */
export function loopOf(s: AfterglowSession): Loop | null {
  const rows = s.activity.filter(r => r.agent === null && r.target !== '').slice(-LOOP_WINDOW)
  const fresh = new Set(rows.slice(-LOOP_FRESH).map(sig))
  const groups = new Map<string, AfterglowCall[]>()
  for (const r of rows) {
    const k = sig(r)
    if (!fresh.has(k)) continue
    const g = groups.get(k)
    if (g === undefined) groups.set(k, [r])
    else g.push(r)
  }
  let best: Loop | null = null
  for (const g of groups.values()) {
    const last = g[g.length - 1]
    if (last === undefined) continue
    const failures = g.filter(r => r.isError).length
    if (g.length < threshold(last, failures)) continue
    // The call that crossed the line names the loop, so it stays the same
    // loop while it goes on and a toast fires once.
    const tipping = g[threshold(last, failures) - 1] ?? last
    if (best === null || g.length > best.count) best = { tool: last.tool, target: last.target, count: g.length, key: tipping.id }
  }
  return best
}
