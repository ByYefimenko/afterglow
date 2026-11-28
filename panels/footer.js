// The bottom line: the phase (the active one lit) and the 5h / 7d limits.
// It also writes the top bar's text into the tmux option @ag_bar, so the
// status line costs no process of its own.

import { execFile } from 'node:child_process'

import { ink, label, MARK } from './style.js'
import { spread } from './term.js'

const PHASES = /** @type {const} */ (['read', 'edit', 'run'])

/** @param {import('./runtime.js').PanelState} state */
export function barText(state) {
  const src = state.source === 'live' ? (state.snap === null ? '○ WAIT' : '● LIVE') : `● ${label(state.source)}`
  return ` ${MARK} afterglow  ${src}  — tok/s · $— · —`
}

/** tmux formats treat # as special: double it. */
/** @param {string} s */
const tmuxSafe = s => s.replaceAll('#', '##')

let lastBar = ''

/** @type {import('./runtime.js').Panel} */
export default {
  name: 'footer',
  fps: 2,
  render(state, w) {
    const i = ink(state.mode)
    const phase = /** @type {string | null} */ (state.snap?.['phase'] ?? null)
    const ph = PHASES.map(p => (p === phase ? i.hot(label(p)) : i.dim(p))).join(i.faint(' · '))
    const left = ` ${i.mid('afterglow')} ${i.faint('│')} ${ph} ${i.faint('│')}`
    const right = `${i.dim('5ч')} ${i.mid('—')} ${i.dim('· 7д')} ${i.mid('—')} `
    return [spread(left, right, w)]
  },
  after(state) {
    if (process.env['TMUX'] === undefined) return
    const bar = barText(state)
    if (bar === lastBar) return
    lastBar = bar
    execFile('tmux', ['set-option', '-q', '@ag_bar', tmuxSafe(bar)], () => {
      execFile('tmux', ['refresh-client', '-S'], () => {})
    })
  },
}
