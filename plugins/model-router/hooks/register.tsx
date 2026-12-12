import { atom, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Decision, RouterMode } from '../types'

export const CHEAP_MODEL = 'haiku'
// A "simple" turn that keeps going past this many model requests was not
// simple: the rest of it goes back to the session's own model.
export const MAX_CHEAP_STEPS = 4

const last = atom({ plugin: 'model-router', key: 'last' } as const, null)

const HARD = /\b(implement|refactor|debug|architect\w*|design|migrat\w*|optimi[sz]\w*|security|vulnerab\w*|race condition|concurren\w*|performance|investigate|root cause|plan|review|rewrite|build|integrat\w*|why does|why is|figure out|across the (code|repo)|whole (code|repo)|step by step)\b/i
const EASY = /^(what('?s| is| are| does)|where is|which|how do i|show|list|print|rename|reformat|format|fix (the |a )?typo|spell|translate|convert|summari[sz]e|explain (briefly|this line|this error)|define|give me|tl;?dr|yes|no|ok|thanks|continue|commit|run )/i

// Decide from the prompt alone, with no model call: cheap, fast, predictable.
export function classify(text: string): { tier: 'cheap' | 'full'; reason: string } {
  const t = text.trim()
  if (t.startsWith('!cheap')) return { tier: 'cheap', reason: 'asked with !cheap' }
  if (t.startsWith('!full')) return { tier: 'full', reason: 'asked with !full' }
  if (t.length === 0) return { tier: 'full', reason: 'no prompt text' }
  if (t.includes('```') || t.split('\n').length > 6) return { tier: 'full', reason: 'code or long input' }
  if (t.length > 280) return { tier: 'full', reason: 'long prompt' }
  if (HARD.test(t)) return { tier: 'full', reason: `complex task ("${t.match(HARD)?.[0]}")` }
  if (EASY.test(t)) return { tier: 'cheap', reason: 'short, simple request' }
  if (t.length < 60) return { tier: 'cheap', reason: 'short prompt' }
  return { tier: 'full', reason: 'not clearly simple' }
}

async function getMode($: EngineInterface): Promise<RouterMode> {
  const m = await $.store.get('mode')
  return m === 'off' || m === 'always' ? m : 'auto'
}

export const register: Register = on => {
  // Per turn, kept only in this copy of the module: a reload mid-turn just
  // lets that turn run on the session's model.
  const decisions = new Map<string, Decision>()

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'router',
      description: 'Model router: auto | off | always, or show stats',
      argumentHint: '[auto|off|always]',
    })
    return started
  })

  on('command.run', { command: 'router' }, async ($, e) => {
    const want = e.args.trim()
    if (want === 'auto' || want === 'off' || want === 'always') {
      await $.store.set('mode', want)
      return { text: `Model router: ${want}.` }
    }
    const stats = ((await $.store.get('stats')) ?? { cheap: 0, full: 0 }) as { cheap: number; full: number }
    return {
      text:
        `Model router is ${await getMode($)}; simple turns go to ${CHEAP_MODEL}. ` +
        `So far ${stats.cheap} turn(s) routed cheap, ${stats.full} kept on the session model. ` +
        'Prefix a prompt with !cheap or !full to choose for one turn.',
    }
  })

  // Strip the !cheap / !full marker so the model never sees it.
  on('prompt.submit', async ($, e, next) => {
    const m = e.text.match(/^\s*!(cheap|full)\b\s*/)
    if (m && !e.command && !e.isMeta) {
      decisions.set('pending', { turnId: 'pending', tier: m[1] === 'cheap' ? 'cheap' : 'full', reason: `asked with !${m[1]}` })
      return next({ ...e, text: e.text.slice(m[0].length) })
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const mode = await getMode($)
    const forced = decisions.get('pending')
    decisions.delete('pending')
    const pick =
      forced ??
      (mode === 'off'
        ? { tier: 'full' as const, reason: 'router off' }
        : mode === 'always'
          ? { tier: 'cheap' as const, reason: 'router set to always' }
          : classify(e.text))
    const decision: Decision = { turnId: e.turnId, tier: pick.tier, reason: pick.reason }
    decisions.set(e.turnId, decision)
    await update($, last, () => decision)

    const stats = ((await $.store.get('stats')) ?? { cheap: 0, full: 0 }) as { cheap: number; full: number }
    await $.store.set('stats', { ...stats, [decision.tier]: stats[decision.tier] + 1 })
    $.ui.status(decision.tier === 'cheap' ? `router → ${CHEAP_MODEL} (${decision.reason})` : undefined)

    return next(e)
  })

  // Every model request of a cheap turn names the cheaper model.
  on('turn.step', async function* ($, e, next) {
    const d = e.agentId === undefined ? decisions.get(e.turnId) : undefined
    if (d?.tier === 'cheap' && e.index < MAX_CHEAP_STEPS) {
      return yield* next({ ...e, model: CHEAP_MODEL })
    }
    if (d?.tier === 'cheap' && e.index === MAX_CHEAP_STEPS) {
      $.ui.status(`router: turn grew past ${MAX_CHEAP_STEPS} steps, back to ${e.model}`)
    }
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) decisions.delete(e.turnId)
    return next(e)
  })
}
