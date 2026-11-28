// Stage 1 placeholders: each panel draws its frame and says what it will show.
// The real panels replace these one by one; the signature stays the same.

import { ink, label } from './style.js'
import { spread } from './term.js'

/**
 * @param {string} name
 * @param {string[]} promise  what the finished panel will show, one line each
 * @returns {import('./runtime.js').Panel}
 */
export function stub(name, promise) {
  return {
    name,
    fps: 2,
    render(state, w, h) {
      const i = ink(state.mode)
      const src = state.source === 'none' ? 'NO CHANNEL' : label(state.source)
      const lines = [spread(i.dim(label('stub')), i.faint(src), w)]
      for (const p of promise) lines.push(i.mid(p))
      while (lines.length < h) lines.push('')
      return lines.slice(0, h)
    },
  }
}
