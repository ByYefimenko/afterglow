// afterglow: see where Claude works. This stage draws the panel, the band
// and the status line from the session's real events. Every hook here only
// watches and hands the event on with next(e); the mod calls no model and
// makes no network request.
import { atom, read, update } from 'claude-code'
import type { Register, Timer } from 'claude-code'

import type { AfterglowMode, AfterglowSession } from '../types'

import { DEMO_REPO, insideSteps, startDemo } from './demo'
import { bandLine, frame, statusText } from './frame'
import type { Usage } from './frame'
import { isMapMoving, mapCells } from './map'
import type { MapLayout } from './map'
import { loopOf } from './loop'
import { bashWrites, beginCall, editedFolders, endCall, FILES_CAP, fileOf, isFileInside, isInRepo, newSession, parseFence, WRITES } from './session'
import { GLYPH, MARK, MOTION, nextMode, PALETTES } from './tokens'
import { Band, MAP_KEY, MARK_KEY, markCells, Pane, PULSE_KEY, pulseCells } from './view'
import type { Kit } from './view'


const PANE = 'afterglow'
const TITLE = 'afterglow'
const REDRAW_EVERY = 3 // full redraws at most one in three frames: < 10 a second
const CLOCK_EVERY = Math.round(1000 / MOTION.frameMs) // the header clock, once a second
const SAVE_EVERY = 90 // the session is kept for a reload every few seconds
const DEMO_ROOT = '/demo'

const tick = atom({ plugin: 'afterglow', key: 'tick' } as const, 0)
const modeAtom = atom({ plugin: 'afterglow', key: 'mode' } as const, 'mono' as AfterglowMode)
const demoAtom = atom({ plugin: 'afterglow', key: 'isDemo' } as const, false)
const workingAtom = atom({ plugin: 'afterglow', key: 'isWorking' } as const, false)
const fenceAtom = atom({ plugin: 'afterglow', key: 'fence' } as const, [] as string[])
const saved = atom({ plugin: 'afterglow', key: 'saved' } as const, newSession(0), { shape: 'session-2' })

export const register: Register = on => {
  // The module's own memory. A reload starts it over; `saved` brings the real
  // session back, and session.start loads the rest again.
  let cwd = ''
  let home: string | undefined
  let tmp: string | undefined
  let repo: string[] = []
  let real: AfterglowSession = newSession(Date.now())
  let demo: AfterglowSession | null = null
  let isDemoWorking = false
  let stopDemo: (() => void) | null = null
  let usage: Usage = {}
  let model = ''
  let mounted: { map: MapLayout | null; isPulsing: boolean; mode: AfterglowMode } | null = null
  let isDirty = false
  let isUnsaved = false

  /** What session.start wires to the engine: the frame loop, the demo and the fence. */
  let ctl: { kick(): void; setDemo(isOn: boolean): Promise<void>; setFence(folders: string[]): Promise<void>; status(): void } | null = null

  const active = () => demo ?? real
  const activeRepo = () => (demo !== null ? DEMO_REPO : repo)
  /** Repo-relative folders that Edit, Write and NotebookEdit must stay inside. */
  let fence: readonly string[] = []

  /** The reason a write is refused, or null when the fence lets it through. */
  const fenceDenies = (tool: string, input: Record<string, unknown>, root: string): string | null => {
    if (fence.length === 0) return null
    let files: string[] = []
    if (tool === 'Bash') files = typeof input.command === 'string' ? bashWrites(input.command, root) : []
    else if (WRITES.has(tool)) {
      const file = fileOf(input, root)
      if (file !== null && isInRepo(file)) files = [file]
    }
    const outside = files.filter(f => !isFileInside(f, fence))
    if (outside.length === 0) return null
    return `afterglow fence: ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside the task's folders (${fence.join(', ')}). Keep changes inside them, or ask the user to widen the fence with /fence.`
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

  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    try {
      home = await $.env.get('HOME')
      tmp = await $.env.get('TMPDIR')
    } catch {
      // Paths then keep their full form.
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
      const isWorking = isDemoWorking || workingNow
      const isMoving = isMapMoving(active(), now)
      if (m !== null && m.map !== null && (isMoving || wasMoving)) {
        const cells = mapCells(m.map, active().files, now, PALETTES[m.mode]).encode()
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

    const setDemo = async (isOn: boolean) => {
      stopDemo?.()
      stopDemo = null
      demo = null
      isDemoWorking = false
      if (isOn) {
        const s = newSession(Date.now())
        demo = s
        stopDemo = startDemo(
          {
            begin: c => safely(() => beginCall(s, { ...c, at: Date.now(), cwd: DEMO_ROOT, home, tmp, agent: null })),
            end: c =>
              safely(() => endCall(s, { ...c, at: Date.now() - c.ms, isBlocked: fenceDenies(c.tool, c.input, DEMO_ROOT) !== null })),
            working: isOn => {
              isDemoWorking = isOn
            },
          },
          (ms, fn) =>
            $.clock.after(ms, () => {
              fn()
              changed(false)
            }),
          insideSteps(DEMO_ROOT),
        )
      }
      await update($, demoAtom, () => isOn)
      changed(false)
    }

    const status = () => $.ui.status(statusText(fence, model, usage.ctx))

    const setFence = async (folders: string[]) => {
      fence = folders
      await update($, fenceAtom, () => [...folders])
      if (folders.length > 0) await $.store.set(fenceKey(cwd), folders)
      else await $.store.delete(fenceKey(cwd))
      status()
      changed(false)
    }

    ctl = {
      kick: () => {
        if (loop === null) loop = $.clock.every(MOTION.frameMs, step)
      },
      setDemo,
      setFence,
      status,
    }

    try {
      await $.command.register({
        name: 'afterglow',
        description: 'Open the afterglow panel: repo map, activity, session (demo · stop)',
        argumentHint: '[demo|stop]',
        immediate: true,
      })
      await $.command.register({
        name: 'fence',
        description: 'Keep edits inside these folders: /fence src/ui tests/ui · /fence off · /fence to see it',
        argumentHint: '[folder…|off]',
        immediate: true,
      })
      // The fence lives in the session's state across a reload, and in the
      // store, per repository, across sessions.
      const kept = await read($, fenceAtom)
      const storedFence = await $.store.get(fenceKey(cwd))
      fence = kept.length > 0 ? kept : Array.isArray(storedFence) ? storedFence.filter((p): p is string => typeof p === 'string') : []
      if (kept.length === 0 && fence.length > 0) await update($, fenceAtom, () => [...fence])
      const restored = await read($, saved)
      if (restored.startedAt > 0 && real.activity.length === 0) real = restored
      const u = await $.session.usage()
      real.startedAt = u.startedAt
      usage = usageOf(u)
      model = await $.session.model()
      const stored = await $.store.get('mode')
      if (stored === 'mono' || stored === 'amber' || stored === 'green') await update($, modeAtom, () => stored)
      if (await read($, demoAtom)) await setDemo(true)
    } catch {
      // A failed restore leaves a fresh session.
    }
    status()

    // The repo's files, for the map; in the background, so a big repository
    // never holds up the first prompt.
    void $.process
      .run(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd, timeoutMs: 8000 })
      .then(r => {
        if (r.exitCode !== 0) return
        repo = r.stdout.split('\n').filter(l => l !== '').slice(0, FILES_CAP)
        changed(false)
      })
      .catch(() => {})
    return next(e)
  })

  /** The loop the toast last named, so each loop is toasted once. */
  let toastedLoop = ''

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

  on('command.run', { command: 'afterglow' }, async ($, e) => {
    const args = e.args.trim().toLowerCase()
    if (args === 'demo') await ctl?.setDemo(true)
    else if (args === 'stop') await ctl?.setDemo(false)
    else if (args !== '') {
      return { text: 'afterglow · /afterglow, /afterglow demo, /afterglow stop', isTextDisplayOnly: true }
    }
    const placed = await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
    const note = args === 'demo' ? ' · demo running' : args === 'stop' ? ' · demo stopped' : ''
    return {
      text: placed.isPlaced ? `afterglow · panel open${note}` : `afterglow · ${placed.reason}`,
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: 'fence' }, async ($, e) => {
    const args = e.args.trim()
    if (args === '') {
      const text = fence.length === 0 ? 'fence off · /fence src/ui tests/ui to set one' : `fence ✓ ${fence.join(' · ')} · /fence off to lift it`
      return { text, isTextDisplayOnly: true }
    }
    if (/^(off|clear|none)$/i.test(args)) {
      await ctl?.setFence([])
      return { text: 'fence off', isTextDisplayOnly: true }
    }
    const folders = parseFence(args, cwd)
    if (folders.length === 0) return { text: `fence · no folder inside the repo in "${args}"`, isTextDisplayOnly: true }
    await ctl?.setFence(folders)
    const missing = folders.filter(p => !repo.some(f => f.startsWith(`${p}/`)))
    const note = missing.length > 0 && demo === null ? ` · not in the repo yet: ${missing.join(', ')}` : ''
    return { text: `fence ✓ ${folders.join(' · ')} · edits elsewhere are refused${note}`, isTextDisplayOnly: true }
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE) mounted = null
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const at = Date.now()
    const input = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    const id = e.tool_use_id ?? `call-${at}`
    safely(() => beginCall(real, { id, at, tool, input, cwd, home, tmp, agent: e.agentId ?? null }))
    changed(true)
    const denied = fenceDenies(tool, input, cwd)
    if (denied !== null) {
      safely(() => endCall(real, { id, tool, at, ms: 0, isError: true, isBlocked: true }))
      changed(true)
      return { deny: denied }
    }
    const result = await next(e)
    safely(() => endCall(real, { id, tool, at, ms: Date.now() - at, isError: result.deny !== undefined || result.isError === true }))
    changed(true)
    safely(() => {
      const loop = loopOf(real)
      if (loop !== null && loop.key !== toastedLoop) {
        toastedLoop = loop.key
        $.ui.toast(`afterglow · ↻ ${loop.tool} ${loop.target} ×${loop.count}: going in circles?`)
      }
    })
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await read($, tick)
    const mode = await read($, modeAtom)
    const isDemo = await read($, demoAtom)
    const isWorking = (await read($, workingAtom)) || isDemoWorking
    const now = Date.now()

    let kit: Kit
    if (e.surface === 'terminal') {
      const { Box, Text, Button, Raster } = $.ui.resolve(e)
      kit = { Box, Text, Button, Raster }
    } else {
      const { Box, Text, Button } = $.ui.resolve(e)
      kit = { Box, Text, Button }
    }
    const f = frame({
      session: active(),
      repo: activeRepo(),
      fence,
      loop: loopOf(active()),
      now,
      columns: e.props.bodyColumns,
      rows: e.props.scroll.bodyRows,
      placement: e.props.placement,
      isWorking,
      isDemo,
      mode,
      usage,
      model,
    })
    mounted = kit.Raster === undefined ? null : { map: f.map, isPulsing: isWorking, mode }
    if (isWorking || isMapMoving(active(), now)) ctl?.kick()

    const press = (id: string) => {
      if (id === 'demo') {
        void read($, demoAtom).then(isOn => ctl?.setDemo(!isOn))
      } else if (id === 'fence') {
        if (fence.length > 0) void ctl?.setFence([])
        else {
          const folders = editedFolders(active())
          if (folders.length > 0) void ctl?.setFence(folders)
          else $.ui.toast('afterglow · nothing edited yet: /fence src/ui to set a fence')
        }
      } else if (id === 'mode') {
        void read($, modeAtom).then(async m => {
          const next = nextMode(m)
          await update($, modeAtom, () => next)
          await $.store.set('mode', next)
        })
      }
    }
    return <Pane kit={kit} f={f} now={now} press={press} />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    await read($, tick)
    if (e.props.hasSurvey) return next(e)
    const isWorking = e.props.isWorking || isDemoWorking
    if (!isWorking) return next(e)
    const mode = await read($, modeAtom)
    const { Box, Text, Button } = $.ui.resolve(e)
    const line = bandLine({ session: active(), fence, loop: loopOf(active()) }, Math.max(10, e.props.bodyColumns))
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
