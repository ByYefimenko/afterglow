// The fence's rules: precedence, patterns, profiles, symlinks. Security
// tests: each names the bypass it closes.
import { expect, test } from 'claude-code/testing'

import { cleanPattern, explain, globRegExp, judge, judgeResolved, parseRules, placeReal, profileRules, rulesOf, rulesText, SECRET_DENY } from '../hooks/fence'
import type { FenceRules, Stat } from '../hooks/fence'
import { relPath } from '../hooks/paths'
import { FIXTURE_REPO } from './fixture'

const R = (allow: string[], deny: string[] = []): FenceRules => ({ allow, deny, strict: false })

test('plain paths match themselves and what is under them, never a sibling with the same prefix', () => {
  const r = R(['src/ui'])
  expect(judge(r, 'src/ui/Button.tsx', 'write').ok).toBe(true)
  expect(judge(r, 'src/ui', 'write').ok).toBe(true)
  expect(judge(r, 'src/ui-kit/Button.tsx', 'write').ok).toBe(false)
  expect(judge(r, 'src/api/client.ts', 'write').ok).toBe(false)
})

test('globs: * within a name, ** across folders, a slashless pattern at any depth', () => {
  expect(globRegExp('src/**/*.ts').test('src/a/b/c.ts')).toBe(true)
  expect(globRegExp('src/**/*.ts').test('src/c.ts')).toBe(true)
  expect(globRegExp('src/*.ts').test('src/a/c.ts')).toBe(false)
  expect(globRegExp('.env*').test('.env.local')).toBe(true)
  expect(globRegExp('.env*').test('config/.env')).toBe(true)
  expect(globRegExp('secrets/**').test('secrets/a/b.txt')).toBe(true)
  expect(globRegExp('secrets/**').test('app/secrets/b.txt')).toBe(false)
  expect(globRegExp('**/secrets/**').test('app/secrets/b.txt')).toBe(true)
  expect(globRegExp('**/secrets/**').test('secrets/b.txt')).toBe(true)
  expect(globRegExp('a?c').test('abc')).toBe(true)
  expect(globRegExp('src/a.b').test('src/aXb')).toBe(false)
})

test('deny wins over allow, and stops reads as well as writes', () => {
  const r = R(['src'], ['src/secrets', '.env*'])
  expect(judge(r, 'src/secrets/key.txt', 'write')).toEqual({ ok: false, why: 'denied', rule: 'src/secrets' })
  expect(judge(r, 'src/secrets/key.txt', 'read').ok).toBe(false)
  expect(judge(r, '.env', 'read').ok).toBe(false)
  expect(judge(r, 'src/app.ts', 'write').ok).toBe(true)
})

test('allow rules govern writes only: reads outside them pass', () => {
  const r = R(['src/ui'])
  expect(judge(r, 'src/api/client.ts', 'read')).toEqual({ ok: true, why: 'read', rule: null })
})

test('a deny-only fence leaves every other write free', () => {
  const r = R([], ['config/production/**'])
  expect(judge(r, 'src/a.ts', 'write').ok).toBe(true)
  expect(judge(r, 'config/production/db.yml', 'write').ok).toBe(false)
})

test('deny rules ignore case (a case-insensitive disk opens .ENV as .env); allow rules do not', () => {
  const r = R(['src/ui'], ['.env*'])
  expect(judge(r, '.ENV', 'read').ok).toBe(false)
  expect(judge(r, 'SRC/UI/a.ts', 'write').ok).toBe(false)
})

test('paths outside the repository are not governed', () => {
  const r = R(['src/ui'], ['.env*'])
  expect(judge(r, '/tmp/out.txt', 'write').why).toBe('outside-repo')
  expect(judge(r, relPath('/repo/../.env', '/repo'), 'read').why).toBe('outside-repo')
})

test('/fence words: !deny, absolute paths made relative, climbing and root dropped', () => {
  expect(parseRules('src/ui/ ./tests/ui !.env* !/repo/secrets .. . /etc **', '/repo')).toEqual({ allow: ['src/ui', 'tests/ui'], deny: ['.env*', 'secrets'], strict: false })
  expect(cleanPattern('src/../..', '/repo')).toBeNull()
  expect(rulesText(R(['a'], ['b']))).toBe('a · !b')
})

test('a fence stored by 0.3 (a folder list) still loads', () => {
  expect(rulesOf(['src/ui', 3, 'tests'])).toEqual({ allow: ['src/ui', 'tests'], deny: [], strict: false })
  expect(rulesOf({ allow: ['a'], deny: ['b'], strict: true })).toEqual({ allow: ['a'], deny: ['b'], strict: true })
  expect(rulesOf(undefined)).toEqual({ allow: [], deny: [], strict: false })
})

test('profiles keep only the paths this repository has, and always deny secrets', () => {
  const fe = profileRules('frontend', FIXTURE_REPO)
  expect(fe?.allow).toEqual(['src/ui'])
  expect(fe?.deny).toEqual([...SECRET_DENY])
  expect(profileRules('backend', FIXTURE_REPO)?.allow).toEqual(['src/api'])
  expect(profileRules('tests', FIXTURE_REPO)?.allow).toContain('tests')
  expect(profileRules('backend', ['README.md'])).toBeNull()
  expect(profileRules('nope', FIXTURE_REPO)).toBeNull()
})

test('the explanation says which rule decided', () => {
  const r = R(['src/ui'], ['.env*'])
  expect(explain(judge(r, '.env', 'read'), '.env', r, 'read')).toContain('deny rule ".env*"')
  expect(explain(judge(r, 'src/api/a.ts', 'write'), 'src/api/a.ts', r, 'write')).toContain('outside the allowed paths (src/ui)')
  expect(explain(judge(r, 'src/ui/a.ts', 'write'), 'src/ui/a.ts', r, 'write')).toContain('allowed by "src/ui"')
})

// Symbolic links, on a made-up disk: /repo/src/ui/link → /repo/src/api,
// /repo/src/ui/out → /etc.
const LINKS: Record<string, string> = { '/repo/src/ui/link': '/repo/src/api', '/repo/src/ui/out': '/etc' }
const EXISTS = new Set(['/', '/repo', '/repo/src', '/repo/src/ui', '/repo/src/api', '/repo/src/api/a.ts', '/etc', '/etc/passwd'])
const stat: Stat = async path => {
  for (const [from, to] of Object.entries(LINKS)) {
    if (path === from || path.startsWith(`${from}/`)) {
      const real = to + path.slice(from.length)
      return EXISTS.has(real) ? { realPath: real } : undefined
    }
  }
  return EXISTS.has(path) ? { realPath: path } : undefined
}

test('placeReal follows a link, and places a file that does not exist yet by its folder', async () => {
  expect(await placeReal('/repo/src/ui/link/a.ts', stat)).toBe('/repo/src/api/a.ts')
  expect(await placeReal('/repo/src/ui/link/new/deep.ts', stat)).toBe('/repo/src/api/new/deep.ts')
  expect(await placeReal('/repo/src/ui/new.ts', stat)).toBe('/repo/src/ui/new.ts')
})

test('a symlink inside an allowed folder cannot reach a forbidden one', async () => {
  const r = R(['src/ui'])
  const real = await placeReal('/repo/src/ui/link/a.ts', stat)
  const v = judgeResolved(r, 'src/ui/link/a.ts', real, '/repo', 'write')
  expect(v.ok).toBe(false)
  expect(v.why).toBe('outside-allow')
})

test('a symlink that leads out of the repository is refused for writes while fenced', async () => {
  const r = R(['src/ui'])
  const real = await placeReal('/repo/src/ui/out/passwd', stat)
  expect(real).toBe('/etc/passwd')
  expect(judgeResolved(r, 'src/ui/out/passwd', real, '/repo', 'write').why).toBe('escapes-repo')
  expect(judgeResolved(R([]), 'src/ui/out/passwd', real, '/repo', 'write').ok).toBe(true)
})

test('a symlink onto a denied path is refused for reads too', async () => {
  const r = R([], ['src/api'])
  const real = await placeReal('/repo/src/ui/link/a.ts', stat)
  expect(judgeResolved(r, 'src/ui/link/a.ts', real, '/repo', 'read').ok).toBe(false)
})
