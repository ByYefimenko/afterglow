// afterglow: a live dot-matrix dashboard of the session. It only watches and
// draws: every hook hands the event on with next(e), it spends no tokens,
// makes no network request, and nothing leaves the machine.
import { atom, read, update } from 'claude-code'
import type { Register, Timer } from 'claude-code'

import type { AfterglowCounters, AfterglowMode, AfterglowSession } from '../types'

import { counterCells, counterLayout } from './counters'
import { startDemo } from './demo'
import { addUsage, beginCall, emptyCounters, endCall, newSession, percentile, stepTowards } from './model'
import type { Usage } from './model'
import { nextMode, PALETTES } from './palette'
import { bandText, COUNTERS_KEY, Pane } from './view'
import type { Actions, Kit, View } from './view'

const PANE = 'afterglow'
const TITLE = 'afterglow'
const FRAME_MS = 50 // blit frames: at most 20 a second
const REDRAW_EVERY = 3 // full redraws: at most one in three frames, < 7 a second
const SAVE_EVERY = 60 // the session is saved for a reload every few seconds

const tick = atom({ plugin: 'afterglow', key: 'tick' } as const, 0)
const modeAtom = atom({ plugin: 'afterglow', key: 'mode' } as const, 'amber' as AfterglowMode)
const bandAtom = atom({ plugin: 'afterglow', key: 'isBandOn' } as const, true)
const demoAtom = atom({ plugin: 'afterglow', key: 'isDemo' } as const, false)
const saved = atom({ plugin: 'afterglow', key: 'saved' } as const, newSession(0), {
  shape: 'session-1',
})

export const register: Register = on => {
  // The module's own memory. A hot reload starts it over; `saved` brings the
  // real session back and the demo restarts fresh.
  let cwd = ''
  let real = newSession(Date.now())
  let demo: AfterglowSession | null = null
  let stopDemo: (() => void) | null = null
  let shown: AfterglowCounters = emptyCounters()
  let mounted: { columns: number; mode: AfterglowMode } | null = null
  let isDirty = false
  let isUnsaved = false

  /** What session.start wires to the engine: the one frame loop and the demo. */
  let ctl: { kick(): void; setDemo(isOn: boolean): Promise<void> } | null = null

  const active = () => demo ?? real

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

  const isSettled = () => {
    const c = active().counters
    return (Object.keys(c) as (keyof AfterglowCounters)[]).every(k => shown[k] === c[k])
  }

  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    let loop: Timer | null = null
    let frame = 0
    let quiet = 0

    // One loop does all the drawing work and stops itself when nothing moves:
    // a blit of the counters each frame they count (<= 20/s), a full redraw
    // when something changed (<= 1 in REDRAW_EVERY frames), a save now and then.
    const step = () => {
      frame++
      const target = active().counters
      const moving = !isSettled()
      if (moving) {
        const stepped = { ...shown }
        for (const k of Object.keys(target) as (keyof AfterglowCounters)[]) stepped[k] = stepTowards(shown[k], target[k])
        shown = stepped
        const m = mounted
        if (m !== null) {
          const cells = counterCells(counterLayout(m.columns), shown, PALETTES[m.mode]).encode()
          void $.ui.blit({ requestId: PANE, key: COUNTERS_KEY, cells }).then(
            r => {
              if ('deny' in r && r.deny !== undefined) mounted = null
            },
            () => {
              mounted = null
            },
          )
        }
      }
      if (isDirty && frame % REDRAW_EVERY === 0) {
        isDirty = false
        void update($, tick, n => n + 1).catch(() => {})
      }
      if (isUnsaved && frame % SAVE_EVERY === 0) {
        isUnsaved = false
        const copy = JSON.parse(JSON.stringify(real)) as AfterglowSession
        void update($, saved, () => copy).catch(() => {})
      }
      quiet = moving || isDirty || isUnsaved || demo !== null ? 0 : quiet + 1
      if (quiet > 20 && loop !== null) {
        loop.cancel()
        loop = null
      }
    }

    const setDemo = async (isOn: boolean) => {
      stopDemo?.()
      stopDemo = null
      demo = null
      if (isOn) {
        const s = newSession(await $.clock.now())
        demo = s
        shown = emptyCounters()
        const root = cwd === '' ? '/repo' : cwd
        stopDemo = startDemo(
          {
            begin: c => safely(() => beginCall(s, { ...c, at: Date.now(), cwd: root })),
            end: c => safely(() => endCall(s, { ...c, at: Date.now() - c.ms, cwd: root })),
            usage: (u, agent) => safely(() => addUsage(s, u, Date.now(), agent)),
            agentStart: a => s.agents.push({ id: a.id, name: a.name, tokens: 0, startedAt: Date.now(), endedAt: null }),
            agentEnd: id => {
              const a = s.agents.find(one => one.id === id)
              if (a !== undefined) a.endedAt = Date.now()
            },
          },
          (ms, fn) =>
            $.clock.after(ms, () => {
              fn()
              changed(false)
            }),
          [],
          root,
        )
      } else {
        shown = { ...real.counters }
      }
      await update($, demoAtom, () => isOn)
      changed(false)
    }

    ctl = {
      kick: () => {
        if (loop === null) loop = $.clock.every(FRAME_MS, step)
      },
      setDemo,
    }

    try {
      await $.command.register({
        name: 'afterglow',
        description: 'Open the live session dashboard (demo · stop · band on|off)',
        argumentHint: '[demo|stop|band on|off]',
        immediate: true,
      })
      const restored = await read($, saved)
      if (restored.startedAt > 0 && real.feed.length === 0) real = restored
      else real.startedAt = await $.clock.now()
      shown = { ...real.counters }
      const stored = await $.store.get('mode')
      if (stored === 'mono' || stored === 'amber' || stored === 'green') {
        await update($, modeAtom, () => stored)
      }
      const band = await $.store.get('isBandOn')
      if (typeof band === 'boolean') await update($, bandAtom, () => band)
      if (await read($, demoAtom)) await setDemo(true)
    } catch {
      // A failed restore leaves a fresh session.
    }
    return next(e)
  })

  on('command.run', { command: 'afterglow' }, async ($, e) => {
    const args = e.args.trim().toLowerCase()
    if (args === 'band off' || args === 'band on') {
      const isOn = args === 'band on'
      await update($, bandAtom, () => isOn)
      await $.store.set('isBandOn', isOn)
      return { text: `afterglow · band ${isOn ? 'on' : 'off'}`, isTextDisplayOnly: true }
    }
    if (args === 'demo') await ctl?.setDemo(true)
    else if (args === 'stop') await ctl?.setDemo(false)
    const placed = await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
    const note = args === 'demo' ? ' · demo running' : args === 'stop' ? ' · demo stopped' : ''
    return {
      text: placed.isPlaced ? `afterglow · panel open${note}` : `afterglow · ${placed.reason}`,
      isTextDisplayOnly: true,
    }
  })

  on('ui.close', ($, e, next) => {
    if (e.id === PANE) mounted = null
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const at = await $.clock.now()
    const input = e as unknown as Record<string, unknown>
    const call = { id: e.tool_use_id ?? `call-${at}`, at, tool: String(e.tool), input, cwd, agent: e.agentId ?? null }
    safely(() => beginCall(real, call))
    changed(true)
    const result = await next(e)
    const ms = (await $.clock.now()) - at
    safely(() => endCall(real, { ...call, ms, isError: result.deny !== undefined || result.isError === true }))
    changed(true)
    return result
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    try {
      if (result.usage !== null) {
        addUsage(real, result.usage as Usage, await $.clock.now(), e.agentId ?? null)
        changed(true)
      }
    } catch {
      // Counting is best effort.
    }
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result.agentId !== undefined) {
      const id = result.agentId
      safely(() => real.agents.push({ id, name: e.description || e.subagentType, tokens: 0, startedAt: Date.now(), endedAt: null }))
      changed(true)
    }
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', ($, e, next) => {
    if (e.agentId !== undefined) {
      const a = real.agents.find(one => one.id === e.agentId)
      if (a !== undefined) {
        a.endedAt = Date.now()
        changed(true)
      }
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await read($, tick)
    const m = await read($, modeAtom)
    const isDemo = await read($, demoAtom)
    const isBandOn = await read($, bandAtom)
    const columns = Math.max(20, e.props.bodyColumns)
    const rows = e.props.scroll.bodyRows
    const isCompact = e.props.placement === 'inline' && rows < 18
    const now = await $.clock.now()

    let kit: Kit
    if (e.surface === 'terminal') {
      const { Box, Text, Button, Raster } = $.ui.resolve(e)
      kit = { Box, Text, Button, Raster }
      mounted = isCompact ? null : { columns, mode: m }
    } else {
      const { Box, Text, Button } = $.ui.resolve(e)
      kit = { Box, Text, Button }
    }
    const v: View = { kit, pal: PALETTES[m], session: active(), shown, now, columns, rows, isCompact, isDemo, isBandOn, mode: m }
    const act: Actions = {
      cycleMode: async () => {
        const mode = nextMode(await read($, modeAtom))
        await update($, modeAtom, () => mode)
        await $.store.set('mode', mode)
      },
      toggleDemo: async () => {
        await ctl?.setDemo(!(await read($, demoAtom)))
      },
      toggleBand: async () => {
        const isOn = !(await read($, bandAtom))
        await update($, bandAtom, () => isOn)
        await $.store.set('isBandOn', isOn)
      },
    }
    return Pane({ v, act })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    await read($, tick)
    if (!(await read($, bandAtom))) return next(e)
    const s = active()
    if (s.counters.tools === 0 && s.counters.tokIn === 0) return next(e)
    const all = Object.values(s.latency).flat()
    const b = bandText(s, await $.clock.now(), percentile(all, 50))
    const pal = PALETTES[await read($, modeAtom)]
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Text color={b.isLive ? pal.hex.hot : pal.hex.dim}>{b.dot}</Text>
        <Text color={pal.hex.mid}> · {b.text}</Text>
        {demo !== null && <Text color={pal.hex.dim}> · demo</Text>}
      </Box>
    )
  })
}
