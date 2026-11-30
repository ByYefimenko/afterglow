// Reading shell commands: good enough to find the paths a command plainly
// names, never good enough to know everything it does. The fence over Bash
// is a seatbelt, not a sandbox: see SECURITY.md. Pure, so tests drive it.
import { baseName, isInRepo, normalize, relPath } from './paths'

/** Shell words, with quotes removed; good enough to find paths, not to run. */
export function shellWords(part: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(part)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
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

const TEST_RE =
  /(?:^|[\s;&|(/])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S+)?|(?:npx\s+|bunx\s+)?(?:jest|vitest|mocha|ava|playwright\s+test|cypress\s+run)|pytest|py\.test|python3?\s+-m\s+(?:pytest|unittest)|go\s+test|cargo\s+(?:test|nextest)|dotnet\s+test|mvn\s+(?:\S+\s+)*test|gradlew?\s+(?:\S+\s+)*test|rspec|phpunit|tox|ctest|make\s+(?:check|test)|deno\s+test|swift\s+test|mix\s+test|claude\s+plugin\s+test)(?=$|[\s;&|)])/

/** True when a command runs a test suite (`npm test`, `pytest`, `go test ./...`, …). */
export const isTestCommand = (command: string): boolean => TEST_RE.test(command)

/** `>|` and `&>` spelled as plain redirections, so pipes and splits read them right. */
const plainRedirects = (command: string) => command.replace(/>\|/g, '>').replace(/&>>/g, '>>').replace(/&>/g, '>')

/** The simple commands of a command line: split on `&&`, `||`, `;`, newlines and pipes. */
function simpleCommands(command: string): { part: string; isPipeHead: boolean }[] {
  const out: { part: string; isPipeHead: boolean }[] = []
  for (const raw of plainRedirects(command).split(/&&|\|\||;|\n/)) {
    raw.split('|').forEach((piece, n) => {
      const part = piece.trim()
      if (part !== '') out.push({ part, isPipeHead: n === 0 })
    })
  }
  return out
}

const PREFIXES = ['sudo', 'env', 'command', 'nohup', 'time', 'nice', 'exec', 'builtin']

/** A simple command's words, redirections and leading `VAR=x` and wrappers dropped. */
function commandWords(part: string): string[] {
  const words = shellWords(part.replace(/\d?[<>]>?\s*(?:&\d|"[^"]*"|'[^']*'|[^\s;|&<>]+)/g, ' '))
  while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) words.shift()
  while (words.length > 1 && PREFIXES.includes(words[0] ?? '')) words.shift()
  return words
}

/** Turns words into repo-relative files, following a leading `cd`. */
function collector(cwd: string) {
  const found = new Set<string>()
  let dir = cwd
  return {
    found,
    get dir() {
      return dir
    },
    cd(arg: string | undefined) {
      if (arg === undefined || /[$`~]/.test(arg)) return
      const next = normalize(arg.startsWith('/') ? arg : `${dir}/${arg}`)
      if (next !== null) dir = next
    },
    add(word: string) {
      if (word === '' || word.startsWith('-') || word.startsWith('&') || /^\/dev\//.test(word) || /[$`*?]/.test(word)) return
      const abs = normalize(word.startsWith('/') ? word : `${dir}/${word}`)
      if (abs === null) return
      const rel = relPath(abs, cwd)
      if (isInRepo(rel)) found.add(rel)
    },
  }
}

const WRITERS: Record<string, 'all' | 'last' | 'afterFirst'> = {
  rm: 'all',
  rmdir: 'all',
  unlink: 'all',
  shred: 'all',
  touch: 'all',
  mkdir: 'all',
  truncate: 'all',
  mv: 'all',
  cp: 'last',
  ln: 'last',
  install: 'last',
  chmod: 'afterFirst',
  chown: 'afterFirst',
  chgrp: 'afterFirst',
}

/** The paths `git rm|mv|restore|checkout -- …` names. */
function gitWrites(args: string[]): string[] {
  const sub = args.find(a => !a.startsWith('-'))
  if (sub === undefined) return []
  const rest = args.slice(args.indexOf(sub) + 1)
  const dashes = rest.indexOf('--')
  if (sub === 'rm' || sub === 'mv' || sub === 'restore') return (dashes >= 0 ? rest.slice(dashes + 1) : rest).filter(a => !a.startsWith('-'))
  if (sub === 'checkout' && dashes >= 0) return rest.slice(dashes + 1)
  return []
}

/**
 * The files a shell command plainly writes, repo-relative: redirections
 * (`>`, `>>`, `>|`, `&>`), `tee`, `sed -i`/`perl -i`, `rm`, `mv`, `cp`,
 * `touch`, `mkdir`, `ln`, `install`, `unlink`, `shred`, `truncate`, `chmod`,
 * `chown`, `dd of=`, and `git rm|mv|restore|checkout --`. Anything subtler
 * (a script, `find -delete`, an editor, a build tool) goes unseen. Paths
 * outside the repo are left out, as the fence never governs them.
 */
export function bashWrites(command: string, cwd: string): string[] {
  const c = collector(cwd)
  for (const { part, isPipeHead } of simpleCommands(command)) {
    // Redirections, wherever they stand: `> f`, `>>f`, `2> f`; not `>&2`.
    for (const m of part.matchAll(/(?:^|[^<>&\d])\d?>>?\s*(?!&)("[^"]*"|'[^']*'|[^\s;|&<>]+)/g)) c.add((m[1] ?? '').replace(/^["']|["']$/g, ''))
    const [prog = '', ...args] = commandWords(part)
    const name = prog.split('/').pop() ?? prog
    const plain = args.filter(a => !a.startsWith('-'))
    if (name === 'cd' && isPipeHead) {
      c.cd(args[0])
      continue
    }
    if (name === 'tee') plain.forEach(w => c.add(w))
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
      ;(hasScript ? files : files.slice(1)).forEach(w => c.add(w))
    } else if (name === 'dd') {
      for (const a of args) if (a.startsWith('of=')) c.add(a.slice(3))
    } else if (name === 'git') gitWrites(args).forEach(w => c.add(w))
    else if (WRITERS[name] === 'all') plain.forEach(w => c.add(w))
    else if (WRITERS[name] === 'afterFirst') plain.slice(1).forEach(w => c.add(w))
    else if (WRITERS[name] === 'last') {
      const last = plain[plain.length - 1]
      if (last !== undefined && plain.length >= 2) c.add(last)
    }
  }
  return [...c.found]
}

const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'od', 'xxd', 'hexdump', 'strings', 'base64', 'source', '.', 'cp', 'diff', 'cmp', 'wc', 'sort', 'uniq', 'cut', 'jq', 'yq'])
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'awk', 'sed'])

/**
 * The files a shell command plainly reads, repo-relative: `cat`, `head`,
 * `less`, `grep`, `source`, input redirections, … For deny rules only:
 * best effort, as anything a program opens on its own goes unseen.
 */
export function bashReads(command: string, cwd: string): string[] {
  const c = collector(cwd)
  for (const { part, isPipeHead } of simpleCommands(command)) {
    for (const m of part.matchAll(/(?:^|[^<\d])\d?<\s*("[^"]*"|'[^']*'|[^\s;|&<>]+)/g)) c.add((m[1] ?? '').replace(/^["']|["']$/g, ''))
    const [prog = '', ...args] = commandWords(part)
    const name = prog.split('/').pop() ?? prog
    if (name === 'cd' && isPipeHead) {
      c.cd(args[0])
      continue
    }
    const plain = args.filter(a => !a.startsWith('-'))
    if (READERS.has(name)) plain.forEach(w => c.add(w))
    // A search's first plain word is its pattern (unless -e gave it).
    else if (SEARCHERS.has(name)) {
      const files: string[] = []
      let hasPattern = false
      for (let k = 0; k < args.length; k++) {
        const a = args[k] ?? ''
        if (a === '-e' || a === '-f' || a === '--regexp' || a === '--file') {
          hasPattern = true
          k++
        } else if (a !== '' && !a.startsWith('-')) files.push(a)
      }
      ;(hasPattern ? files : files.slice(1)).forEach(w => c.add(w))
    }
  }
  return [...c.found]
}

/**
 * The parts of a command afterglow cannot see through, as short reasons:
 * substitutions, `eval`, nested shells, inline interpreter code, `xargs`,
 * `find -delete/-exec`, globs or variables in a write target, and git or
 * archive commands that rewrite many files. Strict mode refuses these while
 * a fence is set. A clean answer does NOT mean the command is safe: a test
 * runner or a script can still write anywhere.
 */
export function bashOpaque(command: string): string[] {
  const out = new Set<string>()
  if (/\$\(|`/.test(command)) out.add('command substitution')
  if (/<\(|>\(/.test(command)) out.add('process substitution')
  for (const { part } of simpleCommands(command)) {
    for (const m of part.matchAll(/(?:^|[^<>&\d])\d?>>?\s*(?!&)("[^"]*"|'[^']*'|[^\s;|&<>]+)/g)) {
      if (/[$*?{]/.test(m[1] ?? '')) out.add('a redirection to a computed path')
    }
    const [prog = '', ...args] = commandWords(part)
    const name = prog.split('/').pop() ?? prog
    if (name === 'eval') out.add('eval')
    if (/^(?:ba|z|da|k|fi)?sh$/.test(name) && args.includes('-c')) out.add(`${name} -c`)
    if (/^(?:python[\d.]*|node|ruby|php|deno|bun)$/.test(name) && args.some(a => a === '-c' || a === '-e' || a === '--eval')) out.add(`${name} inline code`)
    if (name === 'perl' && args.some(a => /^-[a-zA-Z]*e$/.test(a)) && !args.some(a => /^-[a-zA-Z]*i/.test(a))) out.add('perl inline code')
    if (name === 'xargs') out.add('xargs')
    if (name === 'find' && args.some(a => a === '-delete' || a === '-exec' || a === '-execdir' || a === '-ok')) out.add(`find ${args.find(a => a === '-delete' || a.startsWith('-exec') || a === '-ok')}`)
    if (name === 'git' && args.some(a => ['apply', 'am', 'reset', 'clean', 'stash', 'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'switch'].includes(a))) out.add(`git ${args.find(a => !a.startsWith('-'))}`)
    if (name === 'git' && args[0] === 'checkout' && !args.includes('--')) out.add('git checkout')
    if (['patch', 'rsync', 'tar', 'unzip', 'cpio'].includes(name)) out.add(name)
    if ((WRITERS[name] !== undefined || name === 'tee') && args.some(a => /[$*?{]/.test(a))) out.add(`${name} with a glob or variable`)
  }
  return [...out]
}
