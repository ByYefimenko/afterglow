// Path normalization: every path is placed before the fence judges it.
import { expect, test } from 'claude-code/testing'

import { absPath, dirOf, fileOf, isInRepo, normalize, relPath } from '../hooks/paths'
import { isFileInside } from '../hooks/session'

test('`..` is resolved before a path is made repo-relative (no traversal past the fence)', () => {
  expect(relPath('/repo/src/ui/../api/x.ts', '/repo')).toBe('src/api/x.ts')
  expect(isFileInside(relPath('/repo/src/ui/../api/x.ts', '/repo'), ['src/ui'])).toBe(false)
  expect(relPath('/repo/src/ui/./Button.tsx', '/repo')).toBe('src/ui/Button.tsx')
  expect(relPath('/repo//src///ui/Button.tsx', '/repo/')).toBe('src/ui/Button.tsx')
})

test('a path that climbs out of the repo is outside it, however it is spelled', () => {
  expect(relPath('/repo/../etc/passwd', '/repo')).toBe('/etc/passwd')
  expect(isInRepo(relPath('/repo/../etc/passwd', '/repo'))).toBe(false)
  expect(relPath('/repo/../repo-evil/x', '/repo')).toBe('/repo-evil/x')
  expect(isInRepo(relPath('/../../x', '/repo'))).toBe(false)
  expect(isInRepo('a/../../b')).toBe(false)
  expect(isInRepo('src/..')).toBe(false)
})

test('relative tool paths are placed against the working directory', () => {
  expect(fileOf({ file_path: 'src/ui/../api/x.ts' }, '/repo')).toBe('src/api/x.ts')
  expect(fileOf({ file_path: './a.ts' }, '/repo')).toBe('a.ts')
  expect(fileOf({ file_path: '../other/a.ts' }, '/repo')).toBe('/other/a.ts')
  expect(fileOf({ notebook_path: '/repo/nb/a.ipynb' }, '/repo')).toBe('nb/a.ipynb')
  expect(fileOf({ command: 'ls' }, '/repo')).toBeNull()
})

test('normalize and absPath', () => {
  expect(normalize('/a/b/../c/./d')).toBe('/a/c/d')
  expect(normalize('/..')).toBeNull()
  expect(absPath('x/../y', '/repo')).toBe('/repo/y')
  expect(absPath('x', '')).toBeNull()
  expect(relPath('/repo', '/repo')).toBe('.')
  expect(dirOf('src/ui/a.ts')).toBe('src/ui')
  expect(dirOf('a.ts')).toBe('')
})
