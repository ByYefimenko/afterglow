// MAP: a row a folder, a dot a file (a group of files in a big repository),
// drawn as one Raster so a flash repaints with $.ui.blit and no redraw.
//
// The map takes the room it is given and uses it: nested folders two levels
// deep when rows allow, a large spaced dot per file when files are few, a
// folder's dots wrapped over several rows before they are grouped.
import type { AfterglowFile, AfterglowFileState, AfterglowSession } from '../types'

import { Cells, DEFAULT } from './raster'
import { isInRepo } from './session'
import { middle, padL } from './text'
import { GLYPH, MOTION, mix } from './tokens'
import type { Palette } from './tokens'

export const ROOT_LABEL = './ (root)'

/** The repository as a two-level tree: root files, then top folders and their subfolders. */
export type Tree = {
  root: string[]
  /** Top folder → its own files and its subfolders (deeper files go to their subfolder). */
  tops: Map<string, { own: string[]; kids: Map<string, string[]> }>
}

/** The repo's own files and any Claude touched, as a tree, everything sorted. */
export function buildTree(repo: readonly string[], touched: Record<string, AfterglowFile>, ignore: readonly string[] = []): Tree {
  const tree: Tree = { root: [], tops: new Map() }
  const seen = new Set<string>()
  const isIgnored = (f: string) => ignore.some(d => f === d || f.startsWith(`${d}/`))
  const add = (f: string) => {
    if (!isInRepo(f) || seen.has(f)) return
    seen.add(f)
    // An ignored folder stays off the map unless Claude touched a file in it.
    if (isIgnored(f) && touched[f] === undefined) return
    const dirs = f.split('/').filter(p => p !== '')
    dirs.pop()
    const [top, kid] = dirs
    if (top === undefined) {
      tree.root.push(f)
      return
    }
    let t = tree.tops.get(top)
    if (t === undefined) tree.tops.set(top, (t = { own: [], kids: new Map() }))
    if (kid === undefined) {
      t.own.push(f)
      return
    }
    let k = t.kids.get(kid)
    if (k === undefined) t.kids.set(kid, (k = []))
    k.push(f)
  }
  for (const f of repo) add(f)
  for (const f of Object.keys(touched)) add(f)
  tree.root.sort()
  const tops = new Map([...tree.tops.entries()].sort(([a], [b]) => byName(a, b)))
  for (const t of tops.values()) {
    t.own.sort()
    t.kids = new Map([...t.kids.entries()].sort(([a], [b]) => byName(a, b)))
    for (const files of t.kids.values()) files.sort()
  }
  tree.tops = tops
  return tree
}

/**
 * buildTree, remembered: the repo list only changes when it is replaced, and
 * touched files are only ever added, so the repo, the number of touched
 * files and the ignores name the tree. A big repository is sorted once, not
 * on every redraw.
 */
const treeMemo: { repo: readonly string[] | null; touched: number; ignore: string; tree: Tree | null } = { repo: null, touched: -1, ignore: '', tree: null }
export function cachedTree(repo: readonly string[], touched: Record<string, AfterglowFile>, ignore: readonly string[] = []): Tree {
  const n = Object.keys(touched).length
  const ig = ignore.join('\u0000')
  if (treeMemo.tree !== null && treeMemo.repo === repo && treeMemo.touched === n && treeMemo.ignore === ig) return treeMemo.tree
  const tree = buildTree(repo, touched, ignore)
  Object.assign(treeMemo, { repo, touched: n, ignore: ig, tree })
  return tree
}

export const treeSize = (t: Tree) => (t.root.length > 0 ? 1 : 0) + t.tops.size

/** Folders alphabetically, dotfolders last. */
function byName(a: string, b: string): number {
  const rank = (s: string) => (s.startsWith('.') ? 1 : 0)
  return rank(a) - rank(b) || a.localeCompare(b)
}

/** True when a folder lies inside the fence, or the fence inside it. `''` is the root. */
export function isFolderInside(folder: string, fence: readonly string[]): boolean {
  if (fence.length === 0) return true
  return fence.some(p => {
    const q = p.replace(/\/+$/, '')
    return q === '' || folder === q || folder.startsWith(`${q}/`) || (folder !== '' && q.startsWith(`${folder}/`))
  })
}

/** One folder before it is laid out in rows. */
type Group = { key: string; label: string; files: string[] }

/** Two levels: a top folder's row (its own files), then a row per subfolder. */
function treeGroups(t: Tree): Group[] {
  const out: Group[] = []
  if (t.root.length > 0) out.push({ key: '', label: ROOT_LABEL, files: t.root })
  for (const [top, { own, kids }] of t.tops) {
    out.push({ key: top, label: `${top}/`, files: own })
    for (const [kid, files] of kids) out.push({ key: `${top}/${kid}`, label: `  ${kid}`, files })
  }
  return out
}

/** One level: a row per top folder, everything under it on that row. */
function flatGroups(t: Tree): Group[] {
  const out: Group[] = []
  if (t.root.length > 0) out.push({ key: '', label: ROOT_LABEL, files: t.root })
  for (const [top, { own, kids }] of t.tops) out.push({ key: top, label: `${top}/`, files: [...own, ...[...kids.values()].flat()] })
  return out
}

export type MapRow =
  | { label: string; key: string; isInside: boolean; isFirst: boolean; dots: string[][] }
  | { label: string; more: number }

export type MapLayout = {
  columns: number
  /** Content rows: the Raster's height. */
  rows: number
  /** Indent, label, gap, dots, status: the columns each takes. */
  labelW: number
  dotsW: number
  statusW: number
  /** Cells from one dot to the next: 2 is a large dot per file with a space between. */
  step: 1 | 2
  depth: 1 | 2
  hasFence: boolean
  entries: MapRow[]
}

export const INDENT = 1

/** Files per dot so a folder fits `dotsW` on one row. */
export const perDot = (n: number, dotsW: number) => Math.max(1, Math.ceil(n / Math.max(1, dotsW)))

const chunk = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

/** Columns for a given set of labels. */
function widths(labels: readonly string[], columns: number, hasFence: boolean) {
  const isNarrow = columns < 64
  const inner = columns - INDENT * 2
  const statusW = hasFence ? (isNarrow ? 4 : 8) : 0
  const longest = labels.reduce((n, s) => Math.max(n, s.length), 1)
  const labelW = Math.max(6, Math.min(longest, isNarrow ? 12 : 18, Math.floor(inner * 0.34)))
  const dotsW = Math.max(4, inner - labelW - 1 - statusW)
  return { labelW, dotsW, statusW }
}

/** Rows for groups: `wrap` gives each file a dot over as many rows as it takes, else one row of grouped dots. */
function rowsOf(groups: readonly Group[], dotsW: number, step: 1 | 2, wrap: boolean, fence: readonly string[]): MapRow[] {
  const out: MapRow[] = []
  for (const g of groups) {
    const isInside = isFolderInside(g.key, fence)
    let lines: string[][][]
    if (wrap) {
      const cap = step === 2 ? Math.floor((dotsW + 1) / 2) : dotsW
      lines = g.files.length === 0 ? [[]] : chunk(chunk(g.files, 1), cap)
    } else {
      lines = [chunk(g.files, perDot(g.files.length, dotsW))]
    }
    lines.forEach((dots, n) => out.push({ label: n === 0 ? g.label : '', key: g.key, isInside, isFirst: n === 0, dots }))
  }
  return out
}

/** The forms the map tries, richest first: [depth, step, wrap]. */
const FORMS: readonly [1 | 2, 1 | 2, boolean][] = [
  [2, 2, true],
  [2, 1, true],
  [2, 1, false],
  [1, 2, true],
  [1, 1, true],
  [1, 1, false],
]

/**
 * Lays the tree out in at most `rows` rows across `columns`, taking the
 * richest form that fits: two levels before one, large spaced dots before
 * small ones, wrapped rows before grouped dots. When even one row a top
 * folder is too many, the busiest stay and the last row counts the rest.
 */
export function planMap(tree: Tree, touched: Record<string, AfterglowFile>, rows: number, columns: number, fence: readonly string[]): MapLayout {
  const hasFence = fence.length > 0
  const room = Math.max(1, rows)
  for (const [depth, step, wrap] of FORMS) {
    const groups = depth === 2 ? treeGroups(tree) : flatGroups(tree)
    const w = widths(
      groups.map(g => g.label),
      columns,
      hasFence,
    )
    const entries = rowsOf(groups, w.dotsW, step, wrap, fence)
    if (entries.length <= room) return { columns, rows: Math.max(1, entries.length), ...w, step, depth, hasFence, entries }
  }

  // Too many top folders for one row each: keep the busiest.
  const groups = flatGroups(tree)
  const keep = Math.max(0, room - 1)
  const score = (g: Group) => g.files.filter(f => touched[f] !== undefined).length * 1e6 + g.files.length
  const top = new Set([...groups].sort((a, b) => score(b) - score(a)).slice(0, keep))
  const chosen = groups.filter(g => top.has(g))
  const more = groups.length - chosen.length
  const w = widths(
    chosen.map(g => g.label).concat(`+${more} more`),
    columns,
    hasFence,
  )
  const entries: MapRow[] = rowsOf(chosen, w.dotsW, 1, false, fence)
  if (more > 0) entries.push({ label: `+${more} more`, more })
  return { columns, rows: Math.max(1, entries.length), ...w, step: 1, depth: 1, hasFence, entries }
}

/**
 * planMap, remembered: the same tree, room, fence and number of touched
 * files give the same layout. Returns a copy, as spaceOut adds rows to it.
 */
const planMemo: { tree: Tree | null; key: string; layout: MapLayout | null } = { tree: null, key: '', layout: null }
export function cachedPlan(tree: Tree, touched: Record<string, AfterglowFile>, rows: number, columns: number, fence: readonly string[]): MapLayout {
  const key = `${rows}:${columns}:${Object.keys(touched).length}:${fence.join('\u0000')}`
  if (planMemo.tree !== tree || planMemo.key !== key || planMemo.layout === null) Object.assign(planMemo, { tree, key, layout: planMap(tree, touched, rows, columns, fence) })
  const l = planMemo.layout as MapLayout
  return { ...l, entries: [...l.entries] }
}

/**
 * Spends spare rows on air: a blank row before each top folder after the
 * first, when there are rows enough for all of them. Returns how many it used.
 */
export function spaceOut(layout: MapLayout, spare: number): number {
  const starts = layout.entries.flatMap((e, n) => (n > 0 && !('more' in e) && e.isFirst && !e.label.startsWith(' ') ? [n] : []))
  if (starts.length === 0 || spare < starts.length) return 0
  for (const n of [...starts].reverse()) layout.entries.splice(n, 0, { label: '', key: '', isInside: true, isFirst: false, dots: [] })
  layout.rows = layout.entries.length
  return starts.length
}

const RANK: Record<AfterglowFileState, number> = { read: 1, edited: 2, blocked: 3 }

/** One dot: the strongest state of its files and their latest touch. */
export function dotOf(files: readonly string[], touched: Record<string, AfterglowFile>): AfterglowFile | null {
  let best: AfterglowFile | null = null
  let at = 0
  for (const f of files) {
    const t = touched[f]
    if (t === undefined) continue
    at = Math.max(at, t.at)
    if (best === null || RANK[t.state] > RANK[best.state]) best = t
  }
  return best === null ? null : { state: best.state, at }
}

const NEAR_BLACK = 0x161616
const ease = (t: number) => 1 - (1 - t) * (1 - t)

/** The glyph an untouched file gets: large when dots are spaced. */
export const untouchedGlyph = (step: 1 | 2) => (step === 2 ? GLYPH.untouchedBig : GLYPH.untouched)

/** The glyph and colors of one dot at `now`. */
export function paintDot(f: AfterglowFile | null, isInside: boolean, now: number, pal: Palette, step: 1 | 2 = 1): { g: string; fg: number; bg: number } {
  if (f === null) return { g: untouchedGlyph(step), fg: isInside ? pal.rgb.quiet : pal.rgb.line, bg: DEFAULT }
  const age = now - f.at
  if (f.state === 'blocked') {
    const isLit = age >= 0 && age < MOTION.blinks * MOTION.blinkMs && age % MOTION.blinkMs < MOTION.blinkOnMs
    return isLit ? { g: GLYPH.blocked, fg: NEAR_BLACK, bg: pal.rgb.block } : { g: GLYPH.blocked, fg: pal.rgb.block, bg: DEFAULT }
  }
  const g = f.state === 'edited' ? GLYPH.edited : GLYPH.read
  const steady = !isInside ? pal.rgb.outside : f.state === 'edited' ? pal.rgb.accent : pal.rgb.label
  if (age < 0 || age >= MOTION.flashMs) return { g, fg: steady, bg: DEFAULT }
  const k = ease(age / MOTION.flashMs)
  return { g, fg: mix(pal.rgb.hot, steady, k), bg: mix(pal.rgb.line, NEAR_BLACK, k) }
}

/** True while some dot on the map is still moving: O(1), from the newest touch. */
export function isMapMoving(s: AfterglowSession, now: number): boolean {
  const last = s.lastTouchAt ?? Object.values(s.files).reduce((n, f) => Math.max(n, f.at), 0)
  const age = now - last
  return age >= 0 && age < MOTION.flashMs
}

/** How long a folder counts as "just touched" on the map: a marker before its name. */
export const RECENT_MS = 60_000

/** The folders (map keys) with a file touched in the last RECENT_MS. */
export function recentFolders(touched: Record<string, AfterglowFile>, now: number): Set<string> {
  const out = new Set<string>()
  for (const [f, t] of Object.entries(touched)) {
    if (now - t.at > RECENT_MS || now < t.at) continue
    const dirs = f.split('/')
    dirs.pop()
    out.add(dirs[0] ?? '')
    if (dirs.length >= 2) out.add(`${dirs[0]}/${dirs[1]}`)
  }
  return out
}

export function mapCells(layout: MapLayout, touched: Record<string, AfterglowFile>, now: number, pal: Palette, recent: ReadonlySet<string> = new Set()): Cells {
  const cells = new Cells(layout.columns, layout.rows)
  const x0 = INDENT
  const dotsX = x0 + layout.labelW + 1
  layout.entries.forEach((row, y) => {
    if ('more' in row) {
      cells.text(x0, y, middle(row.label, layout.labelW), pal.rgb.label)
      return
    }
    if (row.label !== '') {
      // `middle` trims; keep a subfolder's indent.
      const pad = row.label.length - row.label.trimStart().length
      cells.text(x0 + pad, y, middle(row.label, layout.labelW - pad), row.isInside ? pal.rgb.text : pal.rgb.outside)
    }
    // A folder touched in the last minute: a marker in the margin before its name.
    if (row.isFirst && recent.has(row.key)) cells.set(x0 - 1 + (row.label.length - row.label.trimStart().length), y, GLYPH.recent, pal.rgb.accent)
    row.dots.forEach((files, n) => {
      const d = paintDot(dotOf(files, touched), row.isInside, now, pal, layout.step)
      cells.set(dotsX + n * layout.step, y, d.g, d.fg, d.bg)
    })
    if (layout.statusW > 0 && row.isFirst) {
      const word = layout.statusW >= 8 ? (row.isInside ? 'inside' : 'outside') : row.isInside ? 'in' : 'out'
      cells.text(layout.columns - INDENT - layout.statusW, y, padL(word, layout.statusW), row.isInside ? pal.rgb.label : pal.rgb.outside)
    }
  })
  return cells
}
