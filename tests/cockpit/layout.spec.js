import assert from 'node:assert/strict'
import { test } from 'node:test'

import { check, dump, leaves, place, share } from '../../cockpit/layout.js'
import { PRESETS } from '../../cockpit/presets.js'

const ids = Object.fromEntries(leaves(PRESETS.cockpit ?? { pane: 'x' }).map((n, i) => [n, `%${i}`]))

test('the cockpit at 110x34 is the geometry tmux itself reported', () => {
  const box = place(/** @type {any} */ (PRESETS.cockpit), { x: 0, y: 0, w: 110, h: 34 })
  assert.equal(
    dump(box, ids),
    '858d,110x34,0,0[110x32,0,0{74x32,0,0[74x13,0,0,0,74x18,0,14,1],35x32,75,0[35x3,75,0,2,35x12,75,4,3,35x2,75,17,4,35x12,75,20,5]},110x1,0,33,6]',
  )
})

test('shares always fill the space, borders included', () => {
  for (const total of [3, 10, 47, 120, 300]) {
    const kids = [{ size: '30%' }, { size: 1 }, {}, { min: 5 }]
    const s = share(/** @type {any} */ (kids), total)
    assert.equal(s.reduce((a, b) => a + b, 0) + kids.length - 1, Math.max(total, kids.length * 2 - 1))
    assert.ok(s.every(n => n >= 1), `${total}: ${s}`)
  }
})

test('the right column keeps its bounds and the footer one line', () => {
  for (const [w, h] of [[80, 24], [160, 48], [240, 70]]) {
    const box = /** @type {any} */ (place(/** @type {any} */ (PRESETS.cockpit), { x: 0, y: 0, w, h }))
    const right = box.children[0].children[1]
    assert.ok(right.w >= 24 && right.w <= 44, `${w}: right ${right.w}`)
    assert.equal(box.children[1].h, 1)
    assert.equal(box.children[1].w, w)
  }
})

test('check names the first problem in a user tree', () => {
  assert.equal(check(PRESETS.cockpit), null)
  assert.equal(check({ split: 'diag', children: [] }), 'layout: needs "pane", or "split": "row" | "col"')
  assert.equal(check({ split: 'row', children: [{ pane: 'a', size: 'big' }] }), 'layout.children[0].size: a number of cells or "N%"')
})
