// What afterglow reads out of a shell command, and what it admits it cannot.
import { expect, test } from 'claude-code/testing'

import { bashOpaque, bashReads, bashWrites, isTestCommand } from '../hooks/shell'

const w = (c: string) => bashWrites(c, '/repo').sort()

test('more redirection spellings are writes: >|, &>, &>>', () => {
  expect(w('echo x >| src/a.ts')).toEqual(['src/a.ts'])
  expect(w('make &> build.log')).toEqual(['build.log'])
  expect(w('make &>> build.log')).toEqual(['build.log'])
})

test('more writers: unlink, shred, chmod, dd of=, git rm/mv/restore/checkout --', () => {
  expect(w('unlink src/a.ts')).toEqual(['src/a.ts'])
  expect(w('shred -u secrets/key.pem')).toEqual(['secrets/key.pem'])
  expect(w('chmod +x scripts/run.sh')).toEqual(['scripts/run.sh'])
  expect(w('dd if=/dev/zero of=src/blob.bin bs=1 count=1')).toEqual(['src/blob.bin'])
  expect(w('git rm -q src/old.ts')).toEqual(['src/old.ts'])
  expect(w('git mv src/a.ts lib/a.ts')).toEqual(['lib/a.ts', 'src/a.ts'])
  expect(w('git restore --staged src/a.ts')).toEqual(['src/a.ts'])
  expect(w('git checkout -- src/a.ts')).toEqual(['src/a.ts'])
  expect(w('git checkout main')).toEqual([])
})

test('a write through `..` is placed, not taken at its spelling', () => {
  expect(w('echo x > src/ui/../api/a.ts')).toEqual(['src/api/a.ts'])
  expect(w('cd src/ui && rm ../api/a.ts')).toEqual(['src/api/a.ts'])
})

test('the files a command plainly reads, for deny rules', () => {
  const r = (c: string) => bashReads(c, '/repo').sort()
  expect(r('cat .env')).toEqual(['.env'])
  expect(r('grep -n TOKEN config/.env.local')).toEqual(['config/.env.local'])
  expect(r('grep -e TOKEN -e KEY .env')).toEqual(['.env'])
  expect(r('node script.js < secrets/input.json')).toEqual(['secrets/input.json'])
  expect(r('cd config && head -5 prod.yml')).toEqual(['config/prod.yml'])
  expect(r('npm test')).toEqual([])
})

test('test runs are recognised, other commands are not', () => {
  for (const c of ['npm test', 'npm run test', 'pnpm test -- ui', 'yarn test', 'bun test', 'npx vitest run', 'pytest -x tests/', 'python -m pytest', 'go test ./...', 'cargo test', 'cd app && npm test', 'claude plugin test .']) {
    expect(isTestCommand(c)).toBe(true)
  }
  for (const c of ['npm install', 'git status', 'cat test.ts', 'ls tests', 'npm run build', 'echo testing']) expect(isTestCommand(c)).toBe(false)
})

test('strict mode names what it cannot read; plain commands are clear', () => {
  expect(bashOpaque('echo $(cat a) > b')).toContain('command substitution')
  expect(bashOpaque('eval "$CMD"')).toContain('eval')
  expect(bashOpaque("bash -c 'rm -rf src'")).toContain('bash -c')
  expect(bashOpaque("python3 -c 'open(\"x\",\"w\")'")).toContain('python3 inline code')
  expect(bashOpaque('find . -name "*.tmp" -delete')).toContain('find -delete')
  expect(bashOpaque('ls | xargs rm')).toContain('xargs')
  expect(bashOpaque('echo x > "$OUT"')).toContain('a redirection to a computed path')
  expect(bashOpaque('rm src/*.ts')).toContain('rm with a glob or variable')
  expect(bashOpaque('git reset --hard HEAD')).toContain('git reset')
  expect(bashOpaque('npm test')).toEqual([])
  expect(bashOpaque('git diff --stat')).toEqual([])
  expect(bashOpaque("perl -pi -e 's/a/b/' x.ts")).toEqual([])
})
