// The task fence: which repo paths Claude may change, and which it may not
// touch at all. Pure: register.tsx asks, this module answers.
//
// Rules, in order of precedence:
//   1. A path outside the repository is never governed (except a path that
//      is spelled inside it and resolves outside through a symlink).
//   2. A DENY rule that matches refuses reads and writes. Deny always wins.
//   3. For a read: allowed.
//   4. For a write: with no ALLOW rule, allowed; else it must match one.
//
// Patterns are repo-relative:
//   src/ui        a plain path: that file or folder and everything under it
//   src/**/*.ts   `*` within a name, `**` across folders, `?` one character
//   .env*, *.pem  a pattern with no `/` matches the name at any depth
// Deny rules match without regard to case (a case-insensitive disk opens
// `.ENV` as `.env`); allow rules match exactly.
import { isInRepo, relPath } from './paths'

export type FenceRules = {
  /** Paths writes must stay inside; empty for no limit on writes. */
  allow: string[]
  /** Paths neither read nor written; deny wins over allow. */
  deny: string[]
  /** Refuse shell commands afterglow cannot read while the fence is on. */
  strict: boolean
}

export const NO_RULES: FenceRules = { allow: [], deny: [], strict: false }

export const isFenceOn = (r: FenceRules): boolean => r.allow.length > 0 || r.deny.length > 0

export type Op = 'read' | 'write'

export type Verdict =
  | { ok: true; why: 'no-fence' | 'outside-repo' | 'read' | 'allowed'; rule: string | null }
  | { ok: false; why: 'denied' | 'outside-allow' | 'escapes-repo'; rule: string | null }

const hasGlob = (p: string) => /[*?[]/.test(p)

const globCache = new Map<string, RegExp>()

/** A pattern as a regular expression over a repo-relative path. */
export function globRegExp(pattern: string, isCaseless = false): RegExp {
  const key = `${isCaseless ? 'i' : 's'}:${pattern}`
  const hit = globCache.get(key)
  if (hit !== undefined) return hit
  let body = ''
  if (!hasGlob(pattern)) {
    // A plain path: itself and anything under it.
    body = `${escapeRe(pattern)}(?:/.*)?`
  } else {
    const anywhere = !pattern.includes('/')
    let i = 0
    let re = ''
    while (i < pattern.length) {
      const ch = pattern[i] ?? ''
      if (ch === '*' && pattern[i + 1] === '*') {
        // `**/` any folders (or none), `/**` anything below, bare `**` anything.
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 3
        } else {
          re += '.*'
          i += 2
        }
      } else if (ch === '*') {
        re += '[^/]*'
        i++
      } else if (ch === '?') {
        re += '[^/]'
        i++
      } else {
        re += escapeRe(ch)
        i++
      }
    }
    body = anywhere ? `(?:.*/)?${re}(?:/.*)?` : `${re}(?:/.*)?`
  }
  const out = new RegExp(`^${body}$`, isCaseless ? 'i' : '')
  if (globCache.size > 500) globCache.clear()
  globCache.set(key, out)
  return out
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The first pattern of `list` that matches `rel`, or null. */
export function firstMatch(list: readonly string[], rel: string, isCaseless = false): string | null {
  for (const p of list) if (globRegExp(p, isCaseless).test(rel)) return p
  return null
}

/** Judges one repo-relative path (as `relPath` gives it) for one operation. */
export function judge(rules: FenceRules, rel: string, op: Op): Verdict {
  if (!isFenceOn(rules)) return { ok: true, why: 'no-fence', rule: null }
  if (!isInRepo(rel)) return { ok: true, why: 'outside-repo', rule: null }
  const denied = firstMatch(rules.deny, rel, true)
  if (denied !== null) return { ok: false, why: 'denied', rule: denied }
  if (op === 'read') return { ok: true, why: 'read', rule: null }
  if (rules.allow.length === 0) return { ok: true, why: 'allowed', rule: null }
  const allowed = firstMatch(rules.allow, rel)
  return allowed !== null ? { ok: true, why: 'allowed', rule: allowed } : { ok: false, why: 'outside-allow', rule: null }
}

/** One sentence on a verdict, for `/fence why` and for Claude when refused. */
export function explain(v: Verdict, rel: string, rules: FenceRules, op: Op): string {
  const allow = rules.allow.join(', ')
  switch (v.why) {
    case 'no-fence':
      return `${rel}: no fence is set, nothing is refused.`
    case 'outside-repo':
      return `${rel}: outside the repository; the fence only governs files inside it.`
    case 'read':
      return `${rel}: reading is allowed (allow rules govern writes only; no deny rule matches).`
    case 'allowed':
      return v.rule === null ? `${rel}: ${op === 'write' ? 'writes are' : 'it is'} allowed (no allow rule limits writes; no deny rule matches).` : `${rel}: allowed by "${v.rule}".`
    case 'denied':
      return `${rel}: matches the deny rule "${v.rule ?? ''}"; it may be neither read nor changed.`
    case 'outside-allow':
      return `${rel}: outside the allowed paths (${allow}); it may be read but not changed.`
    case 'escapes-repo':
      return `${rel}: resolves through a symbolic link to ${v.rule ?? 'a place'} outside the repository.`
  }
}

/** A `/fence` word as a repo-relative pattern; null for what cannot be one. */
export function cleanPattern(word: string, cwd: string): string | null {
  let w = word.trim().replace(/\/+$/, '')
  if (w === '') return null
  if (w.startsWith('/')) {
    // An absolute path inside the repo becomes repo-relative; one outside is dropped.
    const rel = relPath(w, cwd)
    if (!isInRepo(rel)) return null
    w = rel
  }
  w = w.replace(/^(?:\.\/)+/, '')
  if (w === '' || w === '.' || w === '**' || w.split('/').includes('..')) return null
  return w
}

/**
 * `/fence` arguments as rules: plain words allow, `!word` denies.
 * `src/ui !src/ui/secret .env*` → allow src/ui, deny src/ui/secret and .env*.
 * Words that climb out of the repo, or name the root itself, are dropped.
 */
export function parseRules(args: string, cwd: string, strict = false): FenceRules {
  const allow: string[] = []
  const deny: string[] = []
  for (const raw of args.split(/[\s,]+/)) {
    if (raw === '') continue
    const isDeny = raw.startsWith('!')
    const p = cleanPattern(isDeny ? raw.slice(1) : raw, cwd)
    if (p === null) continue
    const list = isDeny ? deny : allow
    if (!list.includes(p)) list.push(p)
  }
  return { allow, deny, strict }
}

/** Reads a fence as stored: a folder list (0.3) or rules (0.4+). */
export function rulesOf(stored: unknown): FenceRules {
  if (Array.isArray(stored)) return { allow: stored.filter((p): p is string => typeof p === 'string'), deny: [], strict: false }
  if (stored !== null && typeof stored === 'object') {
    const o = stored as Record<string, unknown>
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : [])
    return { allow: list(o.allow), deny: list(o.deny), strict: o.strict === true }
  }
  return { ...NO_RULES }
}

/** The rules in one short line: `src/ui · tests/ui · !.env*`. */
export function rulesText(r: FenceRules, sep = ' · '): string {
  return [...r.allow, ...r.deny.map(d => `!${d}`)].join(sep)
}

// Profiles.

/** Paths a fence of any built-in profile keeps Claude out of. */
export const SECRET_DENY: readonly string[] = ['.env', '.env.local', '.env.*.local', '.env.production*', '*.pem', '*.key', '*.p12', 'id_rsa*', 'id_ed25519*', '**/secrets/**', '.git/**']

/** Built-in profiles: candidate paths, kept only where the repository has them. */
export const PROFILES: Record<string, { about: string; allow: readonly string[] }> = {
  frontend: {
    about: 'UI code, styles and static assets',
    allow: ['src/components', 'src/ui', 'src/pages', 'src/app', 'src/styles', 'src/hooks', 'src/views', 'app', 'components', 'pages', 'public', 'styles', 'web', 'frontend', 'client', 'ui'],
  },
  backend: {
    about: 'server, API, services and data code',
    allow: ['src/api', 'src/server', 'src/services', 'src/db', 'src/models', 'src/routes', 'server', 'api', 'backend', 'services', 'db', 'migrations', 'cmd', 'internal', 'pkg'],
  },
  tests: {
    about: 'tests and fixtures only',
    allow: ['test', 'tests', '__tests__', 'spec', 'e2e', 'fixtures', '**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/*_test.*', '**/test_*.py'],
  },
}

/**
 * A built-in profile's rules for this repository: its candidate paths that
 * match a file of the repo, and the secret deny rules. Null when no
 * candidate matches (the profile would fence everything out).
 */
export function profileRules(name: string, repo: readonly string[]): FenceRules | null {
  const p = PROFILES[name]
  if (p === undefined) return null
  const allow = repo.length === 0 ? [...p.allow] : p.allow.filter(c => repo.some(f => globRegExp(c).test(f)))
  if (allow.length === 0) return null
  return { allow, deny: [...SECRET_DENY], strict: false }
}

// Symbolic links.

/** What `$.fs.stat(path, { resolve: true })` answers, reduced to what placing needs. */
export type Stat = (path: string) => Promise<{ realPath?: string } | undefined>

/**
 * Where an absolute path really lands: its own real path when it exists,
 * else its nearest existing folder's real path with the rest appended (a
 * Write may create the file and its folders). Null when nothing resolves.
 */
export async function placeReal(abs: string, stat: Stat): Promise<string | null> {
  const parts = abs.split('/').filter(p => p !== '')
  for (let n = parts.length; n >= 0; n--) {
    const head = `/${parts.slice(0, n).join('/')}`
    const s = await stat(head).catch(() => undefined)
    if (s === undefined) continue
    if (s.realPath === undefined) return null
    const rest = parts.slice(n)
    const base = s.realPath.replace(/\/+$/, '')
    return rest.length === 0 ? (base === '' ? '/' : base) : `${base}/${rest.join('/')}`
  }
  return null
}

/**
 * Judges a path as spelled and as it resolves. `realRoot` is the repo's own
 * real path. A path spelled inside the repo that resolves outside it is
 * refused while a fence is on; otherwise the stricter of the two verdicts
 * stands, so a symlink inside an allowed folder cannot reach a forbidden one.
 */
export function judgeResolved(rules: FenceRules, rel: string, realAbs: string | null, realRoot: string, op: Op): Verdict {
  const spelled = judge(rules, rel, op)
  if (!spelled.ok || !isFenceOn(rules) || realAbs === null || realRoot === '') return spelled
  const realRel = relPath(realAbs, realRoot)
  if (realRel === rel) return spelled
  if (!isInRepo(realRel)) return isInRepo(rel) && op === 'write' ? { ok: false, why: 'escapes-repo', rule: realAbs } : spelled
  const real = judge(rules, realRel, op)
  return real.ok ? spelled : real
}
