// The cockpit's tmux session: one per project folder, on afterglow's own
// server (tmux -L afterglow) with afterglow's own config.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { check, dump, leaves, place } from './layout.js'
import { PRESETS, TITLES } from './presets.js'

export const SOCKET = 'afterglow'
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const CONF = join(ROOT, 'cockpit', 'tmux.conf')
export const BIN = join(ROOT, 'bin', 'afterglow.js')

/** @param {string} s */
export const shq = s => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)

/**
 * tmux on afterglow's socket. Throws with tmux's own words on failure.
 * @param {string[]} args
 */
export function tmux(...args) {
  const r = spawnSync('tmux', ['-L', SOCKET, '-f', CONF, ...args], { encoding: 'utf8' })
  if (r.error !== undefined) throw r.error
  if (r.status !== 0) throw new Error(`tmux ${args[0]}: ${(r.stderr || r.stdout).trim()}`)
  return r.stdout.trim()
}

/** @param {string[]} args */
const tmuxOk = (...args) => {
  try {
    tmux(...args)
    return true
  } catch {
    return false
  }
}

/** One session per folder: readable, and unique by a hash of the full path. */
/** @param {string} cwd */
export function sessionName(cwd) {
  const base = basename(cwd).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24) || 'root'
  const hash = createHash('sha1').update(cwd).digest('hex').slice(0, 6)
  return `ag-${base}-${hash}`
}

/** ~/.cache/afterglow/<session>/, readable by this user alone. */
/** @param {string} name */
export function channelDir(name) {
  const cache = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache')
  const base = join(cache, 'afterglow')
  const dir = join(base, name)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(base, 0o700)
  chmodSync(dir, 0o700)
  return dir
}

/** @param {string} name */
export const exists = name => tmuxOk('has-session', '-t', `=${name}`)

/** Whether Claude Code already loads afterglow as an installed plugin. */
function isInstalled() {
  try {
    const p = join(homedir(), '.claude', 'plugins', 'installed_plugins.json')
    const j = JSON.parse(readFileSync(p, 'utf8'))
    return Object.keys(j?.plugins ?? {}).some(k => k === 'afterglow' || k.startsWith('afterglow@'))
  } catch {
    return false
  }
}

/**
 * @param {string} name
 * @returns {import('./layout.js').Node}
 */
export function resolveLayout(name) {
  const tree = PRESETS[name]
  if (tree === undefined) throw new Error(`no layout "${name}" (have: ${Object.keys(PRESETS).join(', ')})`)
  const problem = check(tree)
  if (problem !== null) throw new Error(problem)
  return tree
}

/**
 * The shell command each pane runs.
 * @param {string} pane
 * @param {{ name: string, source: string, claudeArgs: string[] }} o
 */
function paneCommand(pane, o) {
  if (pane === 'claude') {
    const plugin = isInstalled() ? [] : ['--plugin-dir', ROOT]
    const claude = ['claude', ...plugin, ...o.claudeArgs].map(shq).join(' ')
    // When Claude Code exits, the cockpit closes with it.
    return `${claude}; tmux kill-session -t ${shq(`=${o.name}`)}`
  }
  return [process.execPath, BIN, 'panel', pane, '--source', o.source].map(shq).join(' ')
}

/**
 * Creates the cockpit session, detached. Returns its name.
 * @param {{ cwd: string, layout: string, source: 'live' | 'demo' | 'replay', claudeArgs: string[], cols: number, rows: number }} o
 */
export function create(o) {
  const name = sessionName(o.cwd)
  const tree = resolveLayout(o.layout)
  const panes = leaves(tree)
  if (!panes.includes('claude')) throw new Error(`layout "${o.layout}" has no "claude" pane`)
  const channel = channelDir(name)
  const env = [
    `AFTERGLOW_CHANNEL=${channel}`,
    `AFTERGLOW_SESSION=${name}`,
    `AFTERGLOW_SOURCE=${o.source}`,
    `COLORTERM=${process.env['COLORTERM'] || 'truecolor'}`,
  ].flatMap(e => ['-e', e])
  const cmd = { name, source: o.source, claudeArgs: o.claudeArgs }

  /** @type {Record<string, string>} */
  const ids = {}
  const [first, ...rest] = panes
  ids[/** @type {string} */ (first)] = tmux(
    'new-session', '-d', '-s', name, '-n', 'cockpit', '-c', o.cwd,
    '-x', String(o.cols), '-y', String(o.rows), ...env,
    '-P', '-F', '#{pane_id}', paneCommand(/** @type {string} */ (first), cmd),
  )
  for (const p of rest) {
    ids[p] = tmux('split-window', '-d', '-t', `=${name}:cockpit`, '-c', o.cwd, ...env, '-P', '-F', '#{pane_id}', paneCommand(p, cmd))
    // Keep room for the next split; the real geometry comes after.
    tmux('select-layout', '-t', `=${name}:cockpit`, 'tiled')
  }
  for (const p of panes) {
    const id = /** @type {string} */ (ids[p])
    tmux('set-option', '-p', '-t', id, '@ag_name', p)
    tmux('set-option', '-p', '-t', id, '@ag_title', TITLES[p] ?? p)
  }
  tmux('set-option', '-t', name, '@ag_layout', o.layout)
  tmux('set-option', '-t', name, '@ag_bar', ` afterglow  ○ ${o.source === 'live' ? 'WAIT' : o.source.toUpperCase()}`)
  tmux('set-option', '-t', name, '@ag_relayout', [process.execPath, BIN, '_relayout', name].map(shq).join(' '))
  tmux('set-hook', '-t', name, 'window-resized', 'run-shell -b "#{@ag_relayout}"')
  tmux('set-hook', '-t', name, 'client-attached', 'run-shell -b "#{@ag_relayout}"')
  relayout(name)
  tmux('select-pane', '-t', /** @type {string} */ (ids['claude']))
  return name
}

/** Applies the session's layout at the window's current size. */
/** @param {string} name */
export function relayout(name) {
  const layout = tmux('show-options', '-v', '-t', name, '@ag_layout')
  const tree = resolveLayout(layout)
  const [w, h] = tmux('display-message', '-p', '-t', `=${name}:cockpit`, '#{window_width} #{window_height}').split(' ').map(Number)
  /** @type {Record<string, string>} */
  const ids = {}
  for (const line of tmux('list-panes', '-t', `=${name}:cockpit`, '-F', '#{pane_id} #{@ag_name}').split('\n')) {
    const [id, pane] = line.split(' ')
    if (id !== undefined && pane !== undefined && pane !== '') ids[pane] = id
  }
  // tmux fills a layout's cells in the window's pane order (the ids in the
  // string are not used to match), so put the panes in tree order first.
  const order = leaves(tree)
  const current = tmux('list-panes', '-t', `=${name}:cockpit`, '-F', '#{pane_id}').split('\n')
  order.forEach((pane, i) => {
    const want = ids[pane]
    const here = current[i]
    if (want === undefined || here === undefined || want === here) return
    tmux('swap-pane', '-d', '-s', want, '-t', here)
    const j = current.indexOf(want)
    current[j] = here
    current[i] = want
  })
  const box = place(tree, { x: 0, y: 0, w: w ?? 80, h: h ?? 24 })
  tmux('select-layout', '-t', `=${name}:cockpit`, dump(box, ids))
}

/**
 * Attaches the terminal to the session (blocks until detach or close).
 * @param {string} name
 */
export function attach(name) {
  const env = { ...process.env }
  delete env['TMUX']
  return spawnSync('tmux', ['-L', SOCKET, '-f', CONF, 'attach-session', '-t', `=${name}`], { stdio: 'inherit', env }).status ?? 0
}

/** @param {string} name */
export const kill = name => tmuxOk('kill-session', '-t', `=${name}`)
