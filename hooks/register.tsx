// afterglow: see where Claude works. This stage draws the panel, the band
// and the status line from the session's real events, and holds the fence.
// The mod calls no model and makes no network request; the only process it
// runs is `git` (ls-files and status), locally.
//
// What can be refused: `tool.call` runs BEFORE the tool (and before the
// permission prompt), so the fence's `{ deny }` stops the call. Everything
// after `await next(e)` only observes. See SECURITY.md for what the fence
// does not see.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { AfterglowFilter, AfterglowMode, AfterglowRules, AfterglowSession, AfterglowView } from '../types'

import { explain, isFenceOn, judgeResolved, NO_RULES, parseRules, placeReal, PROFILES, profileRules, rulesOf, rulesText } from './fence'
import type { FenceRules, Op, Stat, Verdict } from './fence'
import { bandLine, frame, statusText } from './frame'
import type { Usage } from './frame'
import { correlate, correlationLines, parseStatus, STATUS_ARGV } from './git'
import type { Correlation } from './git'
import { isMapMoving, mapCells, recentFolders } from './map'
import type { MapLayout } from './map'
import { loopConfig, loopNudge, loopOf, loopText, SEVERITY_RANK } from './loop'
import type { Loop } from './loop'
import { absPath, baseName, cleanRoot, fileOf, isInRepo, relPath, searchPathOf, str } from './paths'
import { buildReport, compareReports, historyLines, pushHistory, reportMarkdown, reportOf } from './report'
import type { SessionReport } from './report'
import { beginCall, editedFolders, endCall, FILES_CAP, LOOPS_CAP, newSession, newTotals, upgradeSession, WRITES } from './session'
import { bashOpaque, bashReads, bashWrites } from './shell'
import { nextFilter } from './timeline'
import { GLYPH, MARK, MOTION, nextMode, PALETTES } from './tokens'
import { Band, MAP_KEY, MARK_KEY, markCells, Pane, PULSE_KEY, pulseCells } from './view'
import type { Kit } from './view'

const PANE = 'afterglow'
const TITLE = 'afterglow'
const REDRAW_EVERY = 3 // full redraws at most one in three frames: < 10 a second
const CLOCK_EVERY = Math.round(1000 / MOTION.frameMs) // the header clock, once a second
const SAVE_EVERY = 90 // the session is kept for a reload every few seconds
const GIT_TIMEOUT_MS = 8000
const END_GIT_TIMEOUT_MS = 1500

const tick = atom({ plugin: 'afterglow', key: 'tick' } as const, 0)
const modeAtom = atom({ plugin: 'afterglow', key: 'mode' } as const, 'mono' as AfterglowMode)
const workingAtom = atom({ plugin: 'afterglow', key: 'isWorking' } as const, false)
const fenceAtom = atom({ plugin: 'afterglow', key: 'fence' } as const, [] as string[])
const rulesAtom = atom({ plugin: 'afterglow', key: 'rules' } as const, { allow: [], deny: [], strict: false } as AfterglowRules)
const viewAtom = atom({ plugin: 'afterglow', key: 'view' } as const, 'map' as AfterglowView)
const filterAtom = atom({ plugin: 'afterglow', key: 'filter' } as const, 'all' as AfterglowFilter)
const queryAtom = atom({ plugin: 'afterglow', key: 'query' } as const, '')
// 0.4 sessions carry optional fields only, so 0.3's saved shape still reads.
const saved = atom({ plugin: 'afterglow', key: 'saved' } as const, newSession(0), { shape: 'session-2' })

/** The user's settings, as `userConfig` gives them, made safe. */
function settingsOf(options: unknown) {
  const o = options !== null && typeof options === 'object' ? (options as Record<string, unknown>) : {}
  const history = typeof o.historySize === 'number' && Number.isFinite(o.historySize) ? Math.max(0, Math.min(100, Math.floor(o.historySize))) : 20
  const ignore = typeof o.mapIgnore === 'string' ? o.mapIgnore.split(/[\s,]+/).map(w => w.replace(/^\.\//, '').replace(/\/+$/, '')).filter(w => w !== '' && isInRepo(w)) : []
  return { loop: loopConfig(o.loopSensitivity, o.loopWindowMinutes), nudge: o.loopNudge === true, history, ignore }
}

export const register: Register = (on, options) => {
  const settings = settingsOf(options)

  // The module's own memory. A reload starts it over; `saved` brings the real
  // session back, and session.start loads the rest again.
  let cwd = ''
  /** The repository's real path (symlinks resolved), for the fence's symlink check. */
  let realRoot = ''
  let home: string | undefined
  let tmp: string | undefined
  let repo: string[] = []
  let real: AfterglowSession = newSession(Date.now())
  let usage: Usage = {}
  let model = ''
  let mounted: { map: MapLayout | null; isPulsing: boolean; mode: AfterglowMode } | null = null
  let isDirty = false
  let isUnsaved = false
  let seq = 0
  /** The newest git correlation, for the report view. */
  let lastGit: Correlation | null = null

  /** What session.start wires to the engine: the frame loop and the fence. */
  let ctl: { kick(): void; setRules(r: FenceRules): Promise<void>; status(): void } | null = null

  /** The fence's rules. */
  let rules: FenceRules = { ...NO_RULES }

  type Check = { rel: string; op: Op; tool: string }

  /** The paths a call reads or writes that the fence must judge. */
  const checksOf = (tool: string, input: Record<string, unknown>): Check[] => {
    const out: Check[] = []
    if (tool === 'Bash') {
      const command = str(input.command) ?? ''
      for (const rel of bashWrites(command, cwd)) out.push({ rel, op: 'write', tool })
      if (rules.deny.length > 0) for (const rel of bashReads(command, cwd)) out.push({ rel, op: 'read', tool })
    } else if (WRITES.has(tool)) {
      const file = fileOf(input, cwd)
      if (file !== null) out.push({ rel: file, op: 'write', tool })
    } else if (rules.deny.length > 0 && (tool === 'Read' || tool === 'NotebookRead')) {
      const file = fileOf(input, cwd)
      if (file !== null) out.push({ rel: file, op: 'read', tool })
    } else if (rules.deny.length > 0 && (tool === 'Grep' || tool === 'Glob' || tool === 'LS')) {
      const p = searchPathOf(input, cwd)
      if (p !== null) out.push({ rel: p, op: 'read', tool })
    }
    return out
  }

  /**
   * Why the fence refuses a call, with the files it refuses it for, or null.
   * Each path is judged as spelled and as it resolves through symlinks.
   */
  const fenceDenies = async (stat: Stat, tool: string, input: Record<string, unknown>): Promise<{ deny: string; files: string[] } | null> => {
    if (!isFenceOn(rules)) return null
    if (tool === 'Bash' && rules.strict) {
      const opaque = bashOpaque(str(input.command) ?? '')
      if (opaque.length > 0) {
        return {
          deny: `afterglow fence (strict mode): this command uses ${opaque.join(', ')}, which afterglow cannot check against the fence (${rulesText(rules, ', ')}). Rewrite it as plain commands that name the files they change, or ask the user to run /fence strict off.`,
          files: [],
        }
      }
    }
    const refused: { rel: string; v: Verdict; op: Op }[] = []
    for (const c of checksOf(tool, input)) {
      if (!isInRepo(c.rel)) continue
      const abs = absPath(c.rel, cwd)
      const realAbs = abs === null || realRoot === '' ? null : await placeReal(abs, stat)
      const v = judgeResolved(rules, c.rel, realAbs, realRoot, c.op)
      if (!v.ok) refused.push({ rel: c.rel, v, op: c.op })
    }
    if (refused.length === 0) return null
    const lines = refused.slice(0, 5).map(r => explain(r.v, r.rel, rules, r.op))
    const isDenied = refused.some(r => r.v.why === 'denied' || r.v.why === 'escapes-repo')
    const hint = isDenied
      ? 'These paths are protected for this task: do not try to reach them another way. If the task needs them, ask the user.'
      : 'Keep changes inside the allowed paths, or ask the user to widen the fence with /fence.'
    return { deny: `afterglow fence refused this ${tool} call. ${lines.join(' ')} ${hint}`, files: [...new Set(refused.map(r => r.rel))] }
  }

  const safely = (fn: () => void) => {
    try {
      fn()
    } catch {
      // Watching must never break the session.
    }
  }

  const changed = (isReal: boolean) => {
    isDirty = true
    if (isReal) isUnsaved = true
    ctl?.kick()
  }

  const repoName = () => baseName(cwd) || 'repository'

  const reportNow = (git: Correlation | null = lastGit): SessionReport => buildReport(real, { repo: repoName(), rules, now: Date.now(), git, usage })

  const historyKey = () => `history:${cwd}`

  on('session.start', async ($, e, next) => {
    cwd = cleanRoot(e.cwd)
    try {
      home = await $.env.get('HOME')
      tmp = await $.env.get('TMPDIR')
    } catch {
      // Paths then keep their full form.
    }
    try {
      realRoot = (await $.fs.stat(cwd, { resolve: true })).realPath ?? cwd
    } catch {
      realRoot = cwd
    }
    let loop: Timer | null = null
    let frameNo = 0
    let quiet = 0
    let wasMoving = false

    const blitDenied = () => {
      mounted = null
    }

    // One loop does every moving thing and stops itself when nothing moves:
    // the map's flashes and the WORKING dot by blit, the clock once a second,
    // a redraw when something changed, a save now and then.
    const step = () => {
      frameNo++
      const now = Date.now()
      const m = mounted
      const isWorking = workingNow
      const isMoving = isMapMoving(real, now)
      if (m !== null && m.map !== null && (isMoving || wasMoving)) {
        const cells = mapCells(m.map, real.files, now, PALETTES[m.mode], recentFolders(real.files, now)).encode()
        void $.ui.blit({ requestId: PANE, key: MAP_KEY, cells }).then(r => {
          if ('deny' in r && r.deny !== undefined) blitDenied()
        }, blitDenied)
      }
      wasMoving = isMoving
      if (m !== null && m.isPulsing && isWorking) {
        const cells = pulseCells(GLYPH.working, now, PALETTES[m.mode]).encode()
        void $.ui.blit({ requestId: PANE, key: PULSE_KEY, cells }).then(() => {}, () => {})
      }
      // The wordmark's glow: every second frame, so under 15 a second.
      if (m !== null && isWorking && frameNo % MOTION.markEvery === 0) {
        const cells = markCells(MARK.text, now, true, PALETTES[m.mode]).encode()
        void $.ui.blit({ requestId: PANE, key: MARK_KEY, cells }).then(() => {}, () => {})
      }
      if (isWorking && frameNo % CLOCK_EVERY === 0) isDirty = true
      if (isDirty && frameNo % REDRAW_EVERY === 0) {
        isDirty = false
        void update($, tick, n => n + 1).catch(() => {})
      }
      if (isUnsaved && frameNo % SAVE_EVERY === 0) {
        isUnsaved = false
        const copy = JSON.parse(JSON.stringify(real)) as AfterglowSession
        void update($, saved, () => copy).catch(() => {})
      }
      quiet = isMoving || isWorking || isDirty || isUnsaved ? 0 : quiet + 1
      if (quiet > 30 && loop !== null) {
        loop.cancel()
        loop = null
      }
    }

    const status = () => $.ui.status(statusText([...rules.allow, ...rules.deny.map(d => `!${d}`)], model, usage.ctx))

    const setRules = async (r: FenceRules) => {
      rules = { allow: [...r.allow], deny: [...r.deny], strict: r.strict }
      await update($, fenceAtom, () => [...rules.allow])
      await update($, rulesAtom, () => ({ ...rules, allow: [...rules.allow], deny: [...rules.deny] }))
      if (isFenceOn(rules)) await $.store.set(fenceKey(cwd), rules)
      else await $.store.delete(fenceKey(cwd))
      status()
      changed(false)
    }

    ctl = {
      kick: () => {
        if (loop === null) loop = $.clock.every(MOTION.frameMs, step)
      },
      setRules,
      status,
    }

    try {
      await $.command.register({
        name: 'afterglow',
        description: 'afterglow: open the panel · timeline · report [json] · export <file> · history · compare · git · help',
        argumentHint: '[timeline|report|export|history|compare|git|help]',
        immediate: true,
      })
      await $.command.register({
        name: 'fence',
        description: 'Fence the task: /fence src/ui !.env* · allow/deny <path> · why <path> · profile <name> · save <name> · strict on|off · off',
        argumentHint: '[path… !path…|allow|deny|why|profile|save|strict|off]',
        immediate: true,
      })
      // The fence lives in the session's state across a reload, and in the
      // store, per repository, across sessions.
      const kept = await read($, rulesAtom)
      const keptFolders = await read($, fenceAtom)
      const stored = rulesOf(await $.store.get(fenceKey(cwd)))
      rules = isFenceOn(kept) ? rulesOf(kept) : keptFolders.length > 0 ? rulesOf(keptFolders) : stored
      if (!isFenceOn(kept) && isFenceOn(rules)) {
        await update($, rulesAtom, () => ({ ...rules }))
        await update($, fenceAtom, () => [...rules.allow])
      }
      const restored = await read($, saved)
      if (restored.startedAt > 0 && real.activity.length === 0) real = upgradeSession(restored)
      const u = await $.session.usage()
      real.startedAt = u.startedAt
      usage = usageOf(u)
      model = await $.session.model()
      const storedMode = await $.store.get('mode')
      if (storedMode === 'mono' || storedMode === 'amber' || storedMode === 'green') await update($, modeAtom, () => storedMode)
    } catch {
      // A failed restore leaves a fresh session.
    }
    status()

    // The repo's files, for the map, and git's state at the start, for the
    // correlation; in the background, so a big repository never holds up the
    // first prompt.
    void $.process
      .run(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd, timeoutMs: GIT_TIMEOUT_MS })
      .then(r => {
        if (r.exitCode !== 0) return
        repo = r.stdout.split('\n').filter(l => l !== '').slice(0, FILES_CAP)
        changed(false)
      })
      .catch(() => {})
    if (real.gitBase === undefined) {
      void gitStatus($, cwd, GIT_TIMEOUT_MS).then(st => {
        real.gitBase = st
        changed(true)
      })
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // A report for the history: git within a short bound, as exits stay fast.
    try {
      const st = await gitStatus($, cwd, END_GIT_TIMEOUT_MS)
      const git = st === null ? null : correlate(real, real.gitBase, st, rules)
      await keepReport($, historyKey(), reportNow(git), settings.history)
    } catch {
      // A lost report never holds up an exit.
    }
    if (e.reason === 'clear') {
      // /clear starts a new conversation with no session.start: start over.
      real = newSession(Date.now())
      toastedLoop = ''
      toastedSeverity = 0
      lastGit = null
      void gitStatus($, cwd, GIT_TIMEOUT_MS).then(st => {
        real.gitBase = st
      })
      const copy = JSON.parse(JSON.stringify(real)) as AfterglowSession
      await update($, saved, () => copy).catch(() => {})
      changed(true)
    }
    return next(e)
  })

  /** The loop the toast last named, and how loud, so each loop speaks once per level. */
  let toastedLoop = ''
  let toastedSeverity = 0
  let nudgedLoop = ''

  /** The main loop's turn, as turn.start and turn.complete tell it. */
  let workingNow = false

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      workingNow = true
      await update($, workingAtom, () => true).catch(() => {})
      changed(false)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      workingNow = false
      await update($, workingAtom, () => false).catch(() => {})
      changed(false)
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    safely(() => {
      usage = usageOf(e)
    })
    try {
      model = await $.session.model()
    } catch {
      // Keep the last model name.
    }
    ctl?.status()
    changed(false)
    return next(e)
  })

  const text = (t: string) => ({ text: t, isTextDisplayOnly: true as const })

  on('command.run', { command: 'afterglow' }, async ($, e) => {
    const [sub = '', ...rest] = e.args.trim().split(/\s+/).filter(w => w !== '')
    const arg = rest.join(' ')
    switch (sub.toLowerCase()) {
      case '':
      case 'map':
      case 'timeline': {
        await update($, viewAtom, () => (sub.toLowerCase() === 'timeline' ? 'timeline' : 'map'))
        const placed = await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
        return text(placed.isPlaced ? 'afterglow · panel open' : `afterglow · ${placed.reason}`)
      }
      case 'report':
        return text(arg === 'json' ? JSON.stringify(reportNow(), null, 2) : reportMarkdown(reportNow()))
      case 'export': {
        if (arg === '') return text('afterglow · /afterglow export <file.md|file.json> writes the report there')
        const isJson = arg.toLowerCase().endsWith('.json')
        const st = await gitStatus($, cwd, GIT_TIMEOUT_MS)
        const r = reportNow(st === null ? null : correlate(real, real.gitBase, st, rules))
        try {
          await $.fs.write(arg, isJson ? `${JSON.stringify(r, null, 2)}\n` : `${reportMarkdown(r)}\n`)
          return text(`afterglow · report written to ${arg}`)
        } catch (err) {
          return text(`afterglow · could not write ${arg}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      case 'history': {
        const list = ((await $.store.get(historyKey())) as unknown[] | undefined)?.map(reportOf).filter((x): x is SessionReport => x !== null) ?? []
        if (list.length === 0) return text(settings.history > 0 ? 'afterglow · no past sessions here yet: a report is kept when a session ends' : 'afterglow · history is off (historySize is 0)')
        return text(['afterglow · past sessions in this repository, newest first', ...historyLines(list)].join('\n'))
      }
      case 'compare': {
        const list = ((await $.store.get(historyKey())) as unknown[] | undefined)?.map(reportOf).filter((x): x is SessionReport => x !== null) ?? []
        const prev = list[list.length - 1]
        if (prev === undefined) return text('afterglow · nothing to compare with yet: a report is kept when a session ends')
        return text(['afterglow · the last session against this one', ...compareReports(prev, reportNow())].join('\n'))
      }
      case 'git': {
        const st = await gitStatus($, cwd, GIT_TIMEOUT_MS)
        if (st === null) return text('afterglow · git status gave nothing here (not a git repository, or git failed)')
        lastGit = correlate(real, real.gitBase, st, rules)
        changed(false)
        return text(['afterglow · observed activity beside git status (this is repository state, not proof of who changed what)', ...correlationLines(lastGit)].join('\n'))
      }
      default:
        return text(
          [
            'afterglow',
            '  /afterglow              open the panel (v switches map · timeline · report)',
            '  /afterglow timeline     open the panel on the timeline',
            '  /afterglow report       this session so far, as Markdown (report json for JSON)',
            '  /afterglow export <f>   write the report to f (.md or .json)',
            '  /afterglow history      past sessions in this repository',
            '  /afterglow compare      the last session against this one',
            '  /afterglow git          what was observed beside what git shows changed',
            '  /fence help             the fence',
          ].join('\n'),
        )
    }
  })

  /** What the fence covers, and what it does not, in plain words. */
  const fenceStatus = () => {
    if (!isFenceOn(rules)) return 'fence off · /fence src/ui tests/ui to set one · /fence help'
    const lines = [`fence ✓ ${rulesText(rules)}${rules.strict ? ' · strict' : ''}`]
    if (rules.allow.length > 0) lines.push(`  writes allowed only in: ${rules.allow.join(', ')}`)
    if (rules.deny.length > 0) lines.push(`  never read or written: ${rules.deny.join(', ')}`)
    lines.push('  refused before they run: Edit, Write, MultiEdit, NotebookEdit; Bash commands that plainly name a fenced file' + (rules.deny.length > 0 ? '; Read, NotebookRead, Grep, Glob, LS on a denied path' : ''))
    lines.push(rules.strict ? '  strict: Bash commands afterglow cannot read (substitutions, eval, sh -c, xargs, …) are refused' : '  not seen: what scripts, build tools and test runners write on their own · /fence strict on narrows this')
    lines.push('  a seatbelt, not a sandbox: see SECURITY.md')
    return lines.join('\n')
  }

  on('command.run', { command: 'fence' }, async ($, e) => {
    const args = e.args.trim()
    const [word = '', ...rest] = args.split(/\s+/).filter(w => w !== '')
    const restText = rest.join(' ')
    const cmd = word.toLowerCase()
    if (args === '') return text(fenceStatus())
    if (/^(off|clear|none)$/.test(cmd)) {
      await ctl?.setRules(NO_RULES)
      return text('fence off')
    }
    if (cmd === 'help') {
      return text(
        [
          'fence: keep Claude\'s changes inside the task',
          '  /fence src/ui tests/ui        allow writes only in these paths',
          '  /fence src !src/legacy !.env*  !path denies: neither read nor written (deny wins)',
          '  /fence allow <path…>          add allowed paths · /fence deny <path…> add denied ones',
          '  /fence why <path>             which rule decides for a path',
          `  /fence profile <name>         ${Object.keys(PROFILES).join(', ')}, or one you saved`,
          '  /fence save <name>            keep the current fence as a profile for this repository',
          '  /fence strict on|off          refuse Bash commands afterglow cannot read',
          '  /fence off                    lift it',
          'Patterns: src/ui (that path and below) · src/**/*.ts · .env* (any depth, no slash)',
        ].join('\n'),
      )
    }
    if (cmd === 'why') {
      if (restText === '') return text('fence · /fence why <path>')
      const rel = relPath(restText, cwd)
      const lines: string[] = []
      for (const op of ['write', 'read'] as const) {
        const abs = absPath(rel, cwd)
        const realAbs = abs === null || realRoot === '' || !isInRepo(rel) ? null : await placeReal(abs, p => $.fs.stat(p, { resolve: true }))
        lines.push(`${op}: ${explain(judgeResolved(rules, rel, realAbs, realRoot, op), rel, rules, op)}`)
      }
      return text(lines.join('\n'))
    }
    if (cmd === 'strict') {
      const on_ = /^(on|true|yes)$/i.test(restText)
      if (!on_ && !/^(off|false|no)$/i.test(restText)) return text(`fence strict is ${rules.strict ? 'on' : 'off'} · /fence strict on|off`)
      await ctl?.setRules({ ...rules, strict: on_ })
      return text(on_ ? `fence strict on${isFenceOn(rules) ? '' : ' (it applies once a fence is set)'}` : 'fence strict off')
    }
    if (cmd === 'allow' || cmd === 'deny') {
      const add = parseRules(rest.map(w => (cmd === 'deny' ? `!${w.replace(/^!/, '')}` : w)).join(' '), cwd)
      if (add.allow.length + add.deny.length === 0) return text(`fence · no path inside the repo in "${restText}"`)
      await ctl?.setRules({ allow: [...new Set([...rules.allow, ...add.allow])], deny: [...new Set([...rules.deny, ...add.deny])], strict: rules.strict })
      return text(fenceStatus())
    }
    if (cmd === 'profiles' || (cmd === 'profile' && restText === '')) {
      const custom = Object.keys(await customProfiles($, cwd))
      const lines = Object.entries(PROFILES).map(([n, p]) => {
        const r = profileRules(n, repo)
        return `  ${n.padEnd(9)} ${p.about}: ${r === null ? 'no matching folders in this repo' : r.allow.join(', ')}`
      })
      return text(['fence profiles (/fence profile <name>)', ...lines, ...(custom.length > 0 ? [`  saved here: ${custom.join(', ')}`] : [])].join('\n'))
    }
    if (cmd === 'profile') {
      const custom = await customProfiles($, cwd)
      const own = custom[restText]
      const r = own !== undefined ? rulesOf(own) : profileRules(restText, repo)
      if (r === null) return text(PROFILES[restText] === undefined ? `fence · no profile "${restText}" · /fence profiles` : `fence · the ${restText} profile matches no folder of this repository; set paths with /fence <path…>`)
      await ctl?.setRules({ ...r, strict: r.strict || rules.strict })
      return text(fenceStatus())
    }
    if (cmd === 'save') {
      if (!/^[\w.-]{1,40}$/.test(restText)) return text('fence · /fence save <name> (letters, digits, - _ .)')
      if (!isFenceOn(rules)) return text('fence · nothing to save: set a fence first')
      const custom = await customProfiles($, cwd)
      custom[restText] = rules
      await $.store.set(profilesKey(cwd), custom)
      return text(`fence · saved as "${restText}" · /fence profile ${restText} brings it back`)
    }
    const r = parseRules(args, cwd, rules.strict)
    if (!isFenceOn(r)) return text(`fence · no path inside the repo in "${args}"`)
    await ctl?.setRules(r)
    const missing = r.allow.filter(p => !/[*?[]/.test(p) && repo.length > 0 && !repo.some(f => f === p || f.startsWith(`${p}/`)))
    const note = missing.length > 0 ? `\n  not in the repo yet: ${missing.join(', ')}` : ''
    return text(`${fenceStatus()}${note}`)
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE) mounted = null
    return next(e)
  }).catch(($, e, next) => next(e))

  /** Records a loop once per level; toasts it; answers the note for Claude when asked to. */
  const noticeLoop = (loop: Loop | null): { toast: string; note: string | null } | null => {
    if (loop === null) return null
    const rank = SEVERITY_RANK[loop.severity]
    const isNew = loop.key !== toastedLoop
    if (!isNew && rank <= toastedSeverity) return null
    toastedLoop = loop.key
    toastedSeverity = rank
    const t = (real.totals ??= newTotals())
    t.loops[loop.severity]++
    const list = (real.loops ??= [])
    list.push({ at: Date.now(), category: loop.category, severity: loop.severity, tool: loop.tool, target: loop.target, count: loop.count })
    if (list.length > LOOPS_CAP) list.splice(0, list.length - LOOPS_CAP)
    const toast = `afterglow · ${GLYPH.loop} ${loopText(loop)}`
    if (settings.nudge && loop.severity === 'critical' && nudgedLoop !== loop.key) {
      nudgedLoop = loop.key
      return { toast, note: loopNudge(loop) }
    }
    return { toast, note: null }
  }

  on('tool.call', async ($, e, next) => {
    const at = Date.now()
    const input = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    const id = e.tool_use_id ?? `call-${at}-${++seq}`
    safely(() => beginCall(real, { id, at, tool, input, cwd, home, tmp, agent: e.agentId ?? null }))
    changed(true)
    // Judged before `next`: a refusal here means the tool never runs.
    const denied = await fenceDenies(p => $.fs.stat(p, { resolve: true }), tool, input)
    if (denied !== null) {
      safely(() => endCall(real, { id, tool, at, ms: 0, isError: true, isBlocked: true, reason: denied.deny, blockedFiles: denied.files }))
      changed(true)
      let seen: { toast: string } | null = null
      safely(() => {
        seen = noticeLoop(loopOf(real, settings.loop))
      })
      if (seen !== null) $.ui.toast((seen as { toast: string }).toast)
      return { deny: denied.deny }
    }
    if (isFenceOn(rules) && checksOf(tool, input).length > 0) {
      const t = (real.totals ??= newTotals())
      t.fencePassed = (t.fencePassed ?? 0) + 1
    }
    const result = await next(e)
    const isError = result.deny !== undefined || result.isError === true
    safely(() =>
      endCall(real, {
        id,
        tool,
        at,
        ms: Date.now() - at,
        isError,
        errorText: result.deny ?? (result.isError === true ? result.text : undefined),
        result: result.deny === undefined ? result.result : undefined,
      }),
    )
    changed(true)
    let seen: { toast: string; note: string | null } | null = null
    safely(() => {
      seen = noticeLoop(loopOf(real, settings.loop))
    })
    const notice = seen as { toast: string; note: string | null } | null
    if (notice !== null) $.ui.toast(notice.toast)
    if (notice?.note != null && result.deny === undefined) return { ...result, context: [...(result.context ?? []), notice.note] }
    return result
  }).catch(($, e, next) =>
    // A guard that fails must not let a fenced call through: refuse, unless
    // the call already ran (then replay its result) or no fence is set.
    next.called || !isFenceOn(rules) ? next(e) : { deny: 'afterglow fence: the fence check failed, so the call was refused to stay safe. Ask the user to check /fence.' },
  )

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await read($, tick)
    const mode = await read($, modeAtom)
    const isWorking = await read($, workingAtom)
    const view = await read($, viewAtom)
    const filter = await read($, filterAtom)
    const query = await read($, queryAtom)
    const now = Date.now()

    let kit: Kit
    if (e.surface === 'terminal') {
      const { Box, Text, Button, Input, Raster } = $.ui.resolve(e)
      kit = { Box, Text, Button, Input, Raster }
    } else {
      const { Box, Text, Button, Input } = $.ui.resolve(e)
      kit = { Box, Text, Button, Input }
    }
    const f = frame({
      session: real,
      repo,
      fence: rules.allow,
      rules,
      loop: loopOf(real, settings.loop),
      now,
      columns: e.props.bodyColumns,
      rows: e.props.scroll.bodyRows,
      placement: e.props.placement,
      isWorking,
      mode,
      usage,
      model,
      view,
      filter,
      query,
      report: view === 'report' ? reportMarkdown(reportNow()).split('\n') : undefined,
      ignore: settings.ignore,
    })
    mounted = kit.Raster === undefined ? null : { map: f.map, isPulsing: isWorking, mode }
    if (isWorking || isMapMoving(real, now)) ctl?.kick()

    const press = (id: string) => {
      if (id === 'fence') {
        if (isFenceOn(rules)) void ctl?.setRules(NO_RULES)
        else {
          const folders = editedFolders(real)
          if (folders.length > 0) void ctl?.setRules({ allow: folders, deny: [], strict: rules.strict })
          else $.ui.toast('afterglow · nothing edited yet: /fence src/ui to set a fence')
        }
      } else if (id === 'mode') {
        void read($, modeAtom).then(async m => {
          const next = nextMode(m)
          await update($, modeAtom, () => next)
          await $.store.set('mode', next)
        })
      } else if (id === 'view') {
        void update($, viewAtom, v => (v === 'map' ? 'timeline' : v === 'timeline' ? 'report' : 'map'))
      } else if (id === 'map') {
        void update($, viewAtom, () => 'map')
      } else if (id === 'filter') {
        void update($, filterAtom, nextFilter)
      } else if (id === 'git') {
        void gitStatus($, cwd, GIT_TIMEOUT_MS).then(st => {
          lastGit = st === null ? null : correlate(real, real.gitBase, st, rules)
          if (st === null) $.ui.toast('afterglow · git status gave nothing here')
          changed(false)
        })
      }
    }
    const type = (key: string, value: string) => {
      if (key === 'query') void update($, queryAtom, () => value.slice(0, 200))
    }
    return <Pane kit={kit} f={f} now={now} press={press} type={type} />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    await read($, tick)
    if (e.props.hasSurvey) return next(e)
    const isWorking = e.props.isWorking
    if (!isWorking) return next(e)
    const mode = await read($, modeAtom)
    const { Box, Text, Button } = $.ui.resolve(e)
    const line = bandLine({ session: real, fence: rules.allow, rules, loop: loopOf(real, settings.loop) }, Math.max(10, e.props.bodyColumns))
    return <Band kit={{ Box, Text, Button }} pal={PALETTES[mode]} line={line} />
  })
}

/** The session line's figures from what the engine measured. */
function usageOf(u: { context: { percent?: number }; cost?: { usd: number }; rateLimits: { kind: string; percentUsed: number }[] }): Usage {
  const out: Usage = {}
  if (u.context.percent !== undefined) out.ctx = u.context.percent
  if (u.cost !== undefined) out.usd = u.cost.usd
  const five = u.rateLimits.find(r => r.kind === 'five_hour')
  if (five !== undefined) out.fiveHour = five.percentUsed
  return out
}

/** Where the store keeps a repository's fence. */
const fenceKey = (cwd: string) => `fence:${cwd}`
/** Where the store keeps a repository's saved fence profiles. */
const profilesKey = (cwd: string) => `profiles:${cwd}`

/** `git status` now, parsed; null where git gives none. */
async function gitStatus($: EngineInterface, cwd: string, timeoutMs: number): Promise<Record<string, string> | null> {
  try {
    const r = await $.process.run([...STATUS_ARGV], { cwd, timeoutMs })
    return r.exitCode === 0 ? parseStatus(r.stdout) : null
  } catch {
    return null
  }
}

/** Keeps a session's report in the repository's bounded history. */
async function keepReport($: EngineInterface, key: string, r: SessionReport, keep: number): Promise<void> {
  if (keep <= 0 || r.activity.toolCalls === 0) return
  const history = await $.store.get(key)
  await $.store.set(key, pushHistory(history, r, keep))
}

/** The fence profiles saved for a repository. */
async function customProfiles($: EngineInterface, cwd: string): Promise<Record<string, FenceRules>> {
  const v = await $.store.get(profilesKey(cwd))
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, FenceRules> = {}
  for (const [k, r] of Object.entries(v as Record<string, unknown>)) out[k] = rulesOf(r)
  return out
}
