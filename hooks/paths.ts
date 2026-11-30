// Paths: every path a tool names is made absolute, normalized and then
// repo-relative here, before anything judges it. Pure, so tests drive it.
//
// POSIX paths only: the engine hands absolute paths, and the fence judges
// their spelling. Symbolic links are resolved by the caller (register.tsx,
// through `$.fs.stat`), never here.

/** `a/b/../c` → `/a/c`; null when it climbs above `/`. */
export function normalize(path: string): string | null {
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

/** The working directory without a trailing slash; `''` stays `''`. */
export const cleanRoot = (cwd: string): string => (cwd === '' ? '' : (normalize(cwd) ?? cwd))

/**
 * A path made absolute against `cwd` and normalized: `src/../a.ts` → `/repo/a.ts`.
 * Null when it cannot be placed (it climbs above `/`, or it is relative and
 * there is no working directory).
 */
export function absPath(path: string, cwd: string): string | null {
  if (path.startsWith('/')) return normalize(path)
  const root = cleanRoot(cwd)
  if (root === '') return null
  return normalize(`${root}/${path}`)
}

/**
 * A path relative to the repo root, `..` resolved first, so
 * `/repo/src/ui/../api/x.ts` is `src/api/x.ts`, never "inside src/ui".
 * A path outside the repo comes back absolute; one that cannot be placed
 * comes back as `..`, which no rule treats as inside the repo.
 */
export function relPath(path: string, cwd: string): string {
  const root = cleanRoot(cwd)
  if (root === '') {
    const n = path.startsWith('/') ? normalize(path) : normalize(`/${path}`)
    if (n === null) return '..'
    return path.startsWith('/') ? n : n.slice(1) === '' ? '.' : n.slice(1)
  }
  const abs = absPath(path, root)
  if (abs === null) return '..'
  if (abs === root) return '.'
  if (root === '/') return abs.slice(1)
  if (abs.startsWith(`${root}/`)) return abs.slice(root.length + 1)
  return abs
}

/** True for a repo-relative path: not the root itself, not absolute, never climbing out. */
export const isInRepo = (rel: string): boolean => rel !== '' && rel !== '.' && !rel.startsWith('/') && !rel.split('/').includes('..')

type Loose = Record<string, unknown>
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** The file a call reads or writes, repo-relative, if any. */
export function fileOf(input: Loose, cwd: string): string | null {
  const file = str(input.file_path) ?? str(input.notebook_path)
  return file === undefined ? null : relPath(file, cwd)
}

/** The folder or file a search tool looks in (`Grep`/`Glob` `path`), repo-relative, if named. */
export function searchPathOf(input: Loose, cwd: string): string | null {
  const p = str(input.path)
  return p === undefined || p === '' ? null : relPath(p, cwd)
}

/** The folder part of a repo-relative path, `''` for the root. */
export const dirOf = (rel: string): string => {
  const cut = rel.lastIndexOf('/')
  return cut <= 0 ? '' : rel.slice(0, cut)
}

/** Where the machine's paths live, for shortening them. */
export type Places = { cwd: string; home?: string; tmp?: string }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? p
const STOP = `[^\\s'"\`;|&)<>]*`

/**
 * Shortens the machine's paths inside any text, for display: the repo root
 * goes, a temporary path becomes `tmp/<name>`, the home folder becomes `~`.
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
