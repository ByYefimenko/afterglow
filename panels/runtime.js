// Runs one panel in a tmux pane: the alternate screen, a frame loop, a diff
// of frames so only changed lines are written, synchronized output so a frame
// lands whole, and a full redraw on resize. Panels themselves stay pure:
// render(state, width, height) -> lines.

import { frame, SEQ } from './term.js'

/**
 * @typedef {object} PanelState
 * @property {'live' | 'demo' | 'replay' | 'none'} source  where the data comes from
 * @property {import('./style.js').Mode} mode
 * @property {number} now  epoch ms of this frame
 * @property {Record<string, unknown> | null} snap  the channel's state.json, null until one arrives
 * @property {Record<string, unknown>} local  what the panel keeps between frames (keys, toggles)
 */

/**
 * @typedef {object} Panel
 * @property {string} name
 * @property {number} fps  frames a second while something moves; idle panels redraw on change
 * @property {(state: PanelState, width: number, height: number) => string[]} render
 * @property {(key: string, state: PanelState) => void} [onKey]
 * @property {(state: PanelState) => void} [after]  side effects after a frame (the footer feeds the top bar)
 */

/**
 * @param {Panel} panel
 * @param {{ source: PanelState['source'], read?: () => Record<string, unknown> | null, out?: NodeJS.WriteStream, inp?: NodeJS.ReadStream }} opts
 */
export function run(panel, opts) {
  const out = opts.out ?? process.stdout
  const inp = opts.inp ?? process.stdin
  /** @type {string[]} */
  let prev = []
  let prevKey = ''
  /** @type {PanelState} */
  const state = { source: opts.source, mode: 'mono', now: Date.now(), snap: null, local: {} }

  const size = () => ({ w: Math.max(1, out.columns || 80), h: Math.max(1, out.rows || 24) })

  const draw = () => {
    state.now = Date.now()
    try {
      state.snap = opts.read?.() ?? state.snap
    } catch {
      // A half-written snapshot: keep the last good one, try again next frame.
    }
    const { w, h } = size()
    let lines
    try {
      lines = frame(panel.render(state, w, h), w, h)
    } catch (err) {
      lines = frame([`\x1b[2m${panel.name}: ${String(err instanceof Error ? err.message : err)}\x1b[0m`], w, h)
    }
    const key = `${w}x${h}`
    let buf = ''
    if (key !== prevKey) {
      buf += SEQ.clear
      prev = []
      prevKey = key
    }
    for (let y = 0; y < lines.length; y++) {
      if (lines[y] !== prev[y]) buf += SEQ.at(y + 1) + lines[y]
    }
    prev = lines
    if (buf !== '') out.write(SEQ.syncOn + buf + SEQ.syncOff)
    try {
      panel.after?.(state)
    } catch {
      // Side effects are best effort.
    }
  }

  const cleanup = () => {
    out.write(SEQ.reset + SEQ.wrapOn + SEQ.cursorShow + SEQ.altOff)
    if (inp.isTTY) inp.setRawMode(false)
  }

  out.write(SEQ.altOn + SEQ.cursorHide + SEQ.wrapOff + SEQ.clear)
  if (inp.isTTY) {
    inp.setRawMode(true)
    inp.resume()
    inp.setEncoding('utf8')
    inp.on('data', /** @param {string} key */ key => {
      if (key === '\x03') {
        cleanup()
        process.exit(0)
      }
      panel.onKey?.(key, state)
      draw()
    })
  }
  out.on('resize', draw)
  process.on('SIGTERM', () => {
    cleanup()
    process.exit(0)
  })
  process.on('SIGHUP', () => process.exit(0))

  draw()
  const timer = setInterval(draw, Math.round(1000 / Math.max(1, panel.fps)))
  return () => {
    clearInterval(timer)
    cleanup()
  }
}
