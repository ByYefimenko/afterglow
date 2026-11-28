// Checks what the cockpit needs and says how to get what is missing.

import { spawnSync } from 'node:child_process'

export const NEED = { tmux: [3, 3], node: [22, 0] }

/** "tmux 3.3a", "tmux next-3.6", "tmux 3.8" -> [3, 3] */
/** @param {string} s @returns {[number, number] | null} */
export function parseTmux(s) {
  const m = /(\d+)\.(\d+)/.exec(s)
  return m === null ? null : [Number(m[1]), Number(m[2])]
}

/** @param {[number, number]} v @param {number[]} need */
const atLeast = (v, need) => v[0] > (need[0] ?? 0) || (v[0] === need[0] && v[1] >= (need[1] ?? 0))

/** @param {NodeJS.Platform} os */
function tmuxHint(os) {
  if (os === 'darwin') return 'brew install tmux'
  return 'sudo apt install tmux   (Debian/Ubuntu)\n    sudo dnf install tmux   (Fedora)\n    sudo pacman -S tmux     (Arch)\n  An older distro tmux may be < 3.3: build from https://github.com/tmux/tmux/releases'
}

/** @returns {string[]} problems, each already worded for the person */
export function doctor() {
  /** @type {string[]} */
  const out = []
  const nodeV = /** @type {[number, number]} */ (process.versions.node.split('.').slice(0, 2).map(Number))
  if (!atLeast(nodeV, NEED.node)) {
    out.push(`Node ${process.versions.node} is too old: afterglow needs Node >= 22.\n  nvm install 22   or   brew install node@22`)
  }
  const t = spawnSync('tmux', ['-V'], { encoding: 'utf8' })
  if (t.error !== undefined || t.status !== 0) {
    out.push(`tmux is not installed: the cockpit runs inside its own tmux server.\n  ${tmuxHint(process.platform)}\n  No tmux? /afterglow inside Claude Code opens the in-chat panel instead.`)
  } else {
    const v = parseTmux(t.stdout)
    if (v === null || !atLeast(v, NEED.tmux)) {
      out.push(`${t.stdout.trim()} is too old: afterglow needs tmux >= 3.3 (allow-passthrough, extended keys).\n  ${tmuxHint(process.platform)}`)
    }
  }
  const c = spawnSync('claude', ['--version'], { encoding: 'utf8' })
  if (c.error !== undefined || c.status !== 0) {
    out.push('claude is not on PATH: install Claude Code first.\n  npm install -g @anthropic-ai/claude-code')
  }
  return out
}
