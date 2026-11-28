// Pure session bookkeeping: no `$`, so the tests drive it directly.
import type { AfterglowCall, AfterglowFileState, AfterglowSession } from '../types'

export const ACTIVITY_CAP = 200
export const FILES_CAP = 50000

export const READS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'LS'])
export const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

const RANK: Record<AfterglowFileState, number> = { read: 1, edited: 2, blocked: 3 }

export function newSession(startedAt: number): AfterglowSession {
  return { startedAt, lastAt: 0, calls: 0, activity: [], files: {} }
}

export function shortTool(tool: string): string {
  if (!tool.startsWith('mcp__')) return tool
  const [, server = '', name = ''] = tool.split('__')
  return `${server}·${name}`
}

/** A path relative to the repo root; absolute paths elsewhere stay as given. */
export function relPath(path: string, cwd: string): string {
  if (cwd !== '' && (path === cwd || path.startsWith(`${cwd}/`))) {
    const rest = path.slice(cwd.length).replace(/^\/+/, '')
    return rest === '' ? '.' : rest
  }
  return path.replace(/^\.\//, '')
}

/** True for a repo-relative path (not absolute, not climbing out). */
export const isInRepo = (rel: string) => rel !== '.' && !rel.startsWith('/') && !rel.startsWith('../') && rel !== '..'

type Loose = Record<string, unknown>
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The file a call reads or writes, repo-relative, if any. */
export function fileOf(input: Loose, cwd: string): string | null {
  const file = str(input.file_path) ?? str(input.notebook_path)
  return file === undefined ? null : relPath(file, cwd)
}

/** Where the machine's paths live, for shortening them. */
export type Places = { cwd: string; home?: string; tmp?: string }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? p
const STOP = `[^\\s'"\`;|&)<>]*`

/**
 * Shortens the machine's paths inside any text: the repo root goes, a
 * temporary path becomes `tmp/<name>`, the home folder becomes `~`.
 */
export function tidy(text: string, p: Places): string {
  let s = text
  if (p.cwd !== '' && p.cwd !== '/') {
    s = s.replace(new RegExp(`${esc(p.cwd)}/`, 'g'), '').replace(new RegExp(`${esc(p.cwd)}(?=$|[\\s'"])`, 'g'), '.')
  }
  const temps = ['(?:/private)?/tmp/', '(?:/private)?/var/folders/']
  const t = p.tmp?.replace(/\/+$/, '')
  if (t !== undefined && t !== '') temps.unshift(`(?:/private)?${esc(t.replace(/^\/private/, ''))}/`)
  s = s.replace(new RegExp(`(?:${temps.join('|')})${STOP}`, 'g'), m => {
    const name = baseName(m)
    return name === '' ? 'tmp' : `tmp/${name}`
  })
  const home = p.home?.replace(/\/+$/, '')
  if (home !== undefined && home !== '' && home !== '/') s = s.replace(new RegExp(`${esc(home)}(?=/|$|[\\s'"])`, 'g'), '~')
  else s = s.replace(/\/(?:Users|home)\/[^/\s]+(?=\/|$|\s)/g, '~')
  return s
}

const SETUP = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'source', '.', 'unset', 'true'])
const WRAPPERS = new Set(['npx', 'bunx', 'sudo', 'env', 'time', 'nice', 'nohup', 'exec', 'command'])
const unquote = (w: string) => w.replace(/^['"]|['"]$/g, '')
const isFileArg = (w: string) => !/^['"-]/.test(w) && /(?:^[~/]|\.[A-Za-z0-9]{1,6}$)/.test(w) && /[A-Za-z]/.test(w)

/**
 * A shell command in a few words: its first real command and the file it
 * works on (`sed frame.ts`), or that command as typed when it names no file.
 */
export function summarizeCommand(command: string): string {
  const parts = command
    .split(/&&|\|\||;|\||\n/)
    .map(p => p.trim())
    .filter(p => p !== '')
  const words = (p: string) => p.split(/\s+/).filter(w => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
  const first = parts.find(p => {
    const w = words(p)[0]
    return w !== undefined && !SETUP.has(w)
  })
  const part = first ?? parts[0] ?? command.trim()
  const all = words(part)
  // `npx eslint x.ts` names eslint, not npx.
  while (all.length > 1 && WRAPPERS.has(all[0] ?? '')) all.shift()
  const [prog = '', ...args] = all
  const file = args.find(isFileArg)
  if (prog !== '' && file !== undefined) return `${baseName(prog)} ${baseName(unquote(file))}`
  return all.length > 0 ? all.join(' ') : part
}

/** What a call is about, for ACTIVITY: a file, a description, a pattern. */
export function targetOf(tool: string, input: Loose, places: Places | string): string {
  const p: Places = typeof places === 'string' ? { cwd: places } : places
  const file = fileOf(input, p.cwd)
  if (file !== null) return tidy(file, p)
  return tidy(rawTarget(tool, input), p)
}

function rawTarget(tool: string, input: Loose): string {
  switch (tool) {
    case 'Bash': {
      const d = str(input.description)?.trim()
      return d !== undefined && d !== '' ? d : summarizeCommand(str(input.command) ?? '')
    }
    case 'Grep':
    case 'Glob':
      return str(input.pattern) ?? ''
    case 'WebFetch':
      return str(input.url) ?? ''
    case 'WebSearch':
      return str(input.query) ?? ''
    case 'Agent':
    case 'Task':
      return str(input.description) ?? str(input.subagent_type) ?? ''
    default: {
      const first = Object.values(input).find(v => typeof v === 'string')
      return typeof first === 'string' ? first : ''
    }
  }
}

/** Marks a file, keeping the strongest state it has had. */
export function touch(s: AfterglowSession, file: string, state: AfterglowFileState, at: number): void {
  if (!isInRepo(file)) return
  const was = s.files[file]
  if (was === undefined && Object.keys(s.files).length >= FILES_CAP) return
  const kept = was !== undefined && RANK[was.state] > RANK[state] ? was.state : state
  s.files[file] = { state: kept, at }
}

export type CallStart = {
  id: string
  at: number
  tool: string
  input: Loose
  cwd: string
  home?: string
  tmp?: string
  agent: string | null
}

export function beginCall(s: AfterglowSession, c: CallStart): AfterglowCall {
  const row: AfterglowCall = {
    id: c.id,
    at: c.at,
    tool: shortTool(c.tool),
    target: targetOf(c.tool, c.input, { cwd: c.cwd, home: c.home, tmp: c.tmp }),
    file: fileOf(c.input, c.cwd),
    ms: null,
    isError: false,
    isBlocked: false,
    agent: c.agent,
  }
  s.activity.push(row)
  if (s.activity.length > ACTIVITY_CAP) s.activity.splice(0, s.activity.length - ACTIVITY_CAP)
  s.calls++
  s.lastAt = Math.max(s.lastAt, c.at)
  return row
}

export type CallEnd = { id: string; tool: string; at: number; ms: number; isError: boolean; isBlocked?: boolean }

/** Records a call's end and lights its file on the map. */
export function endCall(s: AfterglowSession, c: CallEnd): void {
  const row = s.activity.find(r => r.id === c.id)
  if (row === undefined) return
  row.ms = c.ms
  row.isError = c.isError
  row.isBlocked = c.isBlocked === true
  const end = c.at + c.ms
  s.lastAt = Math.max(s.lastAt, end)
  if (row.file === null) return
  if (row.isBlocked) touch(s, row.file, 'blocked', end)
  else if (c.isError) return
  else if (WRITES.has(c.tool)) touch(s, row.file, 'edited', end)
  else if (READS.has(c.tool)) touch(s, row.file, 'read', end)
}

/** The row the band shows: the one running, else the newest. */
export function currentCall(s: AfterglowSession): AfterglowCall | undefined {
  for (let i = s.activity.length - 1; i >= 0; i--) {
    const r = s.activity[i]
    if (r !== undefined && r.ms === null) return r
  }
  return s.activity[s.activity.length - 1]
}

/** True when a repo-relative file lies inside one of the fence's folders. */
export function isFileInside(file: string, fence: readonly string[]): boolean {
  if (fence.length === 0) return true
  return fence.some(p => file === p || file.startsWith(`${p}/`))
}

/**
 * `/fence` arguments as repo-relative folders: `src/ui/`, `./src/ui` and an
 * absolute path inside the repo all become `src/ui`. What climbs out of the
 * repo, or names the root itself, is dropped.
 */
export function parseFence(args: string, cwd: string): string[] {
  const out: string[] = []
  for (const word of args.split(/[\s,]+/)) {
    if (word === '') continue
    const rel = relPath(word, cwd).replace(/^(\.\/)+/, '').replace(/\/+$/, '')
    if (rel === '' || !isInRepo(rel) || out.includes(rel)) continue
    out.push(rel)
  }
  return out
}

/** The folders of the files edited so far: what `f` fences to. */
export function editedFolders(s: AfterglowSession): string[] {
  const out = new Set<string>()
  for (const [file, f] of Object.entries(s.files)) {
    if (f.state !== 'edited') continue
    const cut = file.lastIndexOf('/')
    if (cut > 0) out.add(file.slice(0, cut))
  }
  return [...out].sort()
}

/** `a/b/../c` → `a/c`, relative to `/`; null when it climbs above it. */
function normalize(path: string): string | null {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(part)
  }
  return `/${out.join('/')}`
}

/** Shell words, with quotes removed; good enough to find paths, not to run. */
function shellWords(part: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(part)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
}

const WRITERS: Record<string, 'all' | 'last'> = { rm: 'all', rmdir: 'all', touch: 'all', mkdir: 'all', truncate: 'all', mv: 'all', cp: 'last', ln: 'last', install: 'last' }

/**
 * The files a shell command plainly writes, repo-relative: redirections
 * (`>`, `>>`), `tee`, `sed -i`/`perl -i`, and rm, mv, cp, touch, mkdir.
 * Anything subtler (a script, `find -delete`, an editor) goes unseen: the
 * fence over Bash is a seatbelt, not a sandbox. Paths outside the repo are
 * left out, as the fence never governs them.
 */
export function bashWrites(command: string, cwd: string): string[] {
  const found = new Set<string>()
  let dir = cwd
  const add = (word: string) => {
    if (word === '' || word.startsWith('-') || word.startsWith('&') || /^\/dev\//.test(word) || /[$`*?]/.test(word)) return
    const abs = normalize(word.startsWith('/') ? word : `${dir}/${word}`)
    if (abs === null) return
    const rel = relPath(abs, cwd)
    if (isInRepo(rel)) found.add(rel)
  }
  for (const raw of command.split(/&&|\|\||;|\n/)) {
    for (const [n, piece] of raw.split('|').entries()) {
      const part = piece.trim()
      if (part === '') continue
      // Redirections, wherever they stand: `> f`, `>>f`, `2> f`; not `>&2`.
      for (const m of part.matchAll(/(?:^|[^<>&\d])\d?>>?\s*(?!&)("[^"]*"|'[^']*'|[^\s;|&<>]+)/g)) add((m[1] ?? '').replace(/^["']|["']$/g, ''))
      const words = shellWords(part.replace(/\d?>>?\s*(?:&\d|"[^"]*"|'[^']*'|[^\s;|&<>]+)/g, ' '))
      while (words.length > 1 && ['sudo', 'env', 'command', 'nohup', 'time'].includes(words[0] ?? '')) words.shift()
      const [prog = '', ...args] = words
      const name = prog.split('/').pop() ?? prog
      const plain = args.filter(a => !a.startsWith('-'))
      if (name === 'cd' && n === 0) {
        const next = normalize((args[0] ?? '').startsWith('/') ? (args[0] ?? '') : `${dir}/${args[0] ?? ''}`)
        if (args[0] !== undefined && next !== null && !/[$`~]/.test(args[0])) dir = next
        continue
      }
      if (name === 'tee') plain.forEach(add)
      else if ((name === 'sed' || name === 'perl') && args.some(a => /^-[a-zA-Z]*i/.test(a) || a === '--in-place' || a.startsWith('--in-place='))) {
        // `sed -i '' 's/a/b/' f1 f2`, `perl -pi -e 's/a/b/' f`: drop the
        // scripts (after -e, or else the first plain word) and the empty
        // suffix BSD sed takes, and what is left are the files.
        const files: string[] = []
        let hasScript = false
        for (let k = 0; k < args.length; k++) {
          const a = args[k] ?? ''
          if (a === '-e' || a === '-f' || a === '--expression' || /^-[a-zA-Z]*e$/.test(a)) {
            hasScript = true
            k++
          } else if (a !== '' && !a.startsWith('-')) files.push(a)
        }
        ;(hasScript ? files : files.slice(1)).forEach(add)
      } else if (WRITERS[name] === 'all') plain.forEach(add)
      else if (WRITERS[name] === 'last') {
        const last = plain[plain.length - 1]
        if (last !== undefined && plain.length >= 2) add(last)
      }
    }
  }
  return [...found]
}
