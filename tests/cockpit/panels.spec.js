import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseTmux } from '../../cockpit/doctor.js'
import { sessionName, shq } from '../../cockpit/session.js'
import { PANELS } from '../../panels/index.js'
import { fit, frame, strip, width } from '../../panels/term.js'

/** @param {import('../../panels/runtime.js').PanelState['source']} source */
const state = source => ({ source, mode: /** @type {const} */ ('mono'), now: 0, snap: null, local: {} })

test('every panel fills its frame exactly, at any size', () => {
  for (const [name, p] of Object.entries(PANELS)) {
    for (const [w, h] of [[1, 1], [20, 3], [44, 12], [160, 1]]) {
      const lines = frame(p.render(state('live'), w, h), w, h)
      assert.equal(lines.length, h, name)
      for (const l of lines) assert.equal(width(l), w, `${name} ${w}x${h}`)
    }
  }
})

test('snapshot: the footer', () => {
  const lines = PANELS['footer']?.render({ ...state('live'), snap: { phase: 'edit' } }, 72, 1) ?? []
  assert.deepEqual(lines.map(strip), [' afterglow │ read · EDIT · run │                            5ч — · 7д — '])
})

test('snapshot: a stub says where its data comes from', () => {
  const lines = (PANELS['model']?.render(state('demo'), 30, 3) ?? []).map(l => strip(fit(l, 30)))
  assert.deepEqual(lines, ['STUB                      DEMO', 'opus · effort                 ', 'ctx ▮▮▮▯▯▯ · compact mark     '])
})

test('fit clips by cells and keeps colour closed', () => {
  assert.equal(strip(fit('\x1b[31mhello\x1b[0m', 3)), 'hel')
  assert.ok(fit('\x1b[31mhello', 3).endsWith('\x1b[0m'))
  assert.equal(fit('ab', 4), 'ab  ')
})

test('tmux versions and session names', () => {
  assert.deepEqual(parseTmux('tmux 3.3a'), [3, 3])
  assert.deepEqual(parseTmux('tmux next-3.6'), [3, 6])
  assert.equal(parseTmux('tmux master'), null)
  assert.match(sessionName('/Users/me/my.project'), /^ag-my-project-[0-9a-f]{6}$/)
  assert.notEqual(sessionName('/a/x'), sessionName('/b/x'))
  assert.equal(shq("it's"), `'it'\\''s'`)
})
