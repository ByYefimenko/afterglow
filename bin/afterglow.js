#!/usr/bin/env node
// afterglow: the cockpit launcher. Claude Code in one tmux pane, the session's
// live panels in the others. It only watches: zero tokens, nothing leaves
// the machine.

import { doctor } from '../cockpit/doctor.js'
import { attach, create, exists, kill, relayout, sessionName } from '../cockpit/session.js'

const USAGE = `afterglow: a live cockpit around Claude Code

  afterglow up [--layout cockpit] [--detach] [-- claude args]
                     open the cockpit here, or reattach to this folder's one
  afterglow down     close this folder's cockpit
  afterglow demo     the cockpit on synthetic data (Claude Code runs as usual)
  afterglow replay [session]
                     replay a past session from ~/.claude/projects (stage 4)
  afterglow doctor   check tmux, Node and Claude Code
  afterglow panel <name>
                     run one panel in this terminal

Inside: C-b d detaches, C-b X closes. No tmux? /afterglow in Claude Code.`

/** @param {string[]} argv */
function parse(argv) {
  const dash = argv.indexOf('--')
  const own = dash < 0 ? argv : argv.slice(0, dash)
  const claudeArgs = dash < 0 ? [] : argv.slice(dash + 1)
  /** @type {Record<string, string | true>} */
  const flags = {}
  /** @type {string[]} */
  const pos = []
  for (let i = 0; i < own.length; i++) {
    const a = /** @type {string} */ (own[i])
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2)
      const next = own[i + 1]
      if (v !== undefined) flags[/** @type {string} */ (k)] = v
      else if ((k === 'layout' || k === 'source') && next !== undefined) {
        flags[k] = next
        i++
      } else flags[/** @type {string} */ (k)] = true
    } else pos.push(a)
  }
  return { cmd: pos[0] ?? 'help', pos: pos.slice(1), flags, claudeArgs }
}

/** @param {string} msg */
function fail(msg) {
  process.stderr.write(`afterglow: ${msg}\n`)
  process.exit(1)
}

function needDeps() {
  const problems = doctor()
  if (problems.length > 0) fail(`missing what the cockpit needs:\n\n- ${problems.join('\n- ')}\n`)
}

/**
 * @param {'live' | 'demo' | 'replay'} source
 * @param {ReturnType<typeof parse>} a
 */
function up(source, a) {
  needDeps()
  const cwd = process.cwd()
  const name = sessionName(cwd)
  if (process.env['TMUX']?.includes('/afterglow,')) fail('already inside a cockpit (C-b d to detach first)')
  if (exists(name)) {
    if (a.claudeArgs.length > 0 || source !== 'live') {
      process.stderr.write(`afterglow: reattaching to ${name}; run "afterglow down" first to start it fresh\n`)
    }
  } else {
    const layout = typeof a.flags['layout'] === 'string' ? a.flags['layout'] : 'cockpit'
    try {
      create({
        cwd,
        layout,
        source,
        claudeArgs: a.claudeArgs,
        cols: process.stdout.columns || 160,
        rows: process.stdout.rows || 48,
      })
    } catch (err) {
      kill(name)
      fail(err instanceof Error ? err.message : String(err))
    }
  }
  if (a.flags['detach'] === true || !process.stdout.isTTY) {
    process.stdout.write(`${name}\n`)
    return
  }
  process.exit(attach(name))
}

async function main() {
  const a = parse(process.argv.slice(2))
  switch (a.cmd) {
    case 'up':
      return up('live', a)
    case 'demo':
      return up('demo', a)
    case 'replay':
      return fail('replay arrives in stage 4')
    case 'down': {
      const name = sessionName(process.cwd())
      process.stdout.write(kill(name) ? `afterglow: closed ${name}\n` : `afterglow: no cockpit open in this folder\n`)
      return
    }
    case 'doctor': {
      const problems = doctor()
      process.stdout.write(problems.length === 0 ? 'afterglow: tmux, Node and Claude Code are ready\n' : `- ${problems.join('\n- ')}\n`)
      process.exit(problems.length === 0 ? 0 : 1)
    }
    case 'panel': {
      const { PANELS } = await import('../panels/index.js')
      const { run } = await import('../panels/runtime.js')
      const name = a.pos[0] ?? ''
      const panel = PANELS[name]
      if (panel === undefined) return fail(`no panel "${name}" (have: ${Object.keys(PANELS).join(', ')})`)
      const src = a.flags['source']
      const source = src === 'demo' || src === 'replay' || src === 'live' ? src : process.env['AFTERGLOW_CHANNEL'] ? 'live' : 'none'
      run(panel, { source })
      return
    }
    case '_relayout':
      try {
        relayout(a.pos[0] ?? '')
      } catch {
        // A resize during teardown: nothing to lay out.
      }
      return
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(`${USAGE}\n`)
      return
    default:
      fail(`unknown command "${a.cmd}"\n\n${USAGE}`)
  }
}

void main()
