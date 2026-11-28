// Layouts as plain split trees, turned into exact tmux geometry.
//
//   { "split": "row" | "col", "children": [ ... ], size?, min?, max? }
//   { "pane": "<panel name or claude>", size?, min?, max? }
//
// `row` puts children side by side, `col` stacks them. `size` is cells (a
// number), a share of the parent ("30%"), or absent (an equal share of what
// is left). `min` / `max` clamp it in cells. The tree becomes a tmux layout
// string, applied with select-layout, so geometry is the same on every
// attach and is recomputed when the window is resized.

/**
 * @typedef {{ size?: number | string, min?: number, max?: number }} Sizing
 * @typedef {Sizing & { pane: string }} Leaf
 * @typedef {Sizing & { split: 'row' | 'col', children: Node[] }} Split
 * @typedef {Leaf | Split} Node
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect
 * @typedef {Rect & ({ pane: string } | { split: 'row' | 'col', children: Box[] })} Box
 */

/** @param {Node} n @returns {n is Split} */
export const isSplit = n => 'split' in n

/** Every pane name in the tree, in tree order. */
/** @param {Node} n @returns {string[]} */
export function leaves(n) {
  return isSplit(n) ? n.children.flatMap(leaves) : [n.pane]
}

/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

/**
 * Splits `total` cells among children, leaving one cell between neighbours
 * for tmux's border. Every child gets at least one cell.
 * @param {Node[]} kids
 * @param {number} total
 * @returns {number[]}
 */
export function share(kids, total) {
  const room = Math.max(kids.length, total - (kids.length - 1))
  /** @type {(number | null)[]} */
  const want = kids.map(k => {
    const lo = k.min ?? 1
    const hi = k.max ?? Infinity
    if (typeof k.size === 'number') return clamp(k.size, lo, hi)
    if (typeof k.size === 'string' && k.size.endsWith('%')) {
      return clamp(Math.round((room * parseFloat(k.size)) / 100), lo, hi)
    }
    return null
  })
  const fixed = want.reduce((a, v) => a + (v ?? 0), 0)
  const flexN = want.filter(v => v === null).length
  let rest = room - fixed
  /** @type {number[]} */
  const sizes = want.map((v, i) => {
    if (v !== null) return v
    const k = /** @type {Node} */ (kids[i])
    const each = Math.floor(rest / Math.max(1, flexN))
    return clamp(each, k.min ?? 1, k.max ?? Infinity)
  })
  // Give the rounding remainder (or take the overflow) from the flexible
  // children first, then from the largest, never below one cell.
  let diff = room - sizes.reduce((a, b) => a + b, 0)
  /** The child to grow or shrink: a flexible one first, then the largest. */
  const pick = () => {
    let best = -1
    for (let i = 0; i < sizes.length; i++) {
      const s = /** @type {number} */ (sizes[i])
      if (diff < 0 && s <= 1) continue
      if (best < 0) {
        best = i
        continue
      }
      const bf = want[best] === null
      const f = want[i] === null
      if (f !== bf ? f : s > /** @type {number} */ (sizes[best])) best = i
    }
    return best
  }
  while (diff !== 0) {
    const i = pick()
    if (i < 0) break
    const step = diff > 0 ? diff : -Math.min(-diff, /** @type {number} */ (sizes[i]) - 1)
    sizes[i] = /** @type {number} */ (sizes[i]) + step
    diff -= step
  }
  return sizes
}

/**
 * @param {Node} n
 * @param {Rect} r
 * @returns {Box}
 */
export function place(n, r) {
  if (!isSplit(n)) return { ...r, pane: n.pane }
  const isRow = n.split === 'row'
  const sizes = share(n.children, isRow ? r.w : r.h)
  /** @type {Box[]} */
  const children = []
  let at = isRow ? r.x : r.y
  n.children.forEach((c, i) => {
    const s = /** @type {number} */ (sizes[i])
    children.push(place(c, isRow ? { x: at, y: r.y, w: s, h: r.h } : { x: r.x, y: at, w: r.w, h: s }))
    at += s + 1
  })
  return { ...r, split: n.split, children }
}

/** tmux's layout checksum (layout-custom.c). */
/** @param {string} s */
export function checksum(s) {
  let c = 0
  for (let i = 0; i < s.length; i++) {
    c = (c >> 1) + ((c & 1) << 15)
    c += s.charCodeAt(i)
    c &= 0xffff
  }
  return c.toString(16).padStart(4, '0')
}

/**
 * The tmux layout string for a placed tree.
 * @param {Box} b
 * @param {Record<string, string>} ids  pane name -> tmux pane id ("%3")
 */
export function dump(b, ids) {
  /** @param {Box} x @returns {string} */
  const cell = x => {
    const head = `${x.w}x${x.h},${x.x},${x.y}`
    if ('pane' in x) {
      const id = ids[x.pane]
      if (id === undefined) throw new Error(`no tmux pane for "${x.pane}"`)
      return `${head},${id.replace(/^%/, '')}`
    }
    const inner = x.children.map(cell).join(',')
    return x.split === 'row' ? `${head}{${inner}}` : `${head}[${inner}]`
  }
  const body = cell(b)
  return `${checksum(body)},${body}`
}

/**
 * Checks a user's tree; returns a message for the first problem, or null.
 * @param {unknown} n
 * @param {string} [at]
 * @returns {string | null}
 */
export function check(n, at = 'layout') {
  if (typeof n !== 'object' || n === null) return `${at}: expected an object`
  const o = /** @type {Record<string, unknown>} */ (n)
  const size = o['size']
  if (size !== undefined && typeof size !== 'number' && !(typeof size === 'string' && /^\d+(\.\d+)?%$/.test(size))) {
    return `${at}.size: a number of cells or "N%"`
  }
  if ('pane' in o) return typeof o['pane'] === 'string' ? null : `${at}.pane: a panel name`
  if (o['split'] !== 'row' && o['split'] !== 'col') return `${at}: needs "pane", or "split": "row" | "col"`
  const kids = o['children']
  if (!Array.isArray(kids) || kids.length === 0) return `${at}.children: a non-empty list`
  for (let i = 0; i < kids.length; i++) {
    const m = check(kids[i], `${at}.children[${i}]`)
    if (m !== null) return m
  }
  return null
}
