import { addAgent, eventually, itemsOf, open, settings } from './bench'
import { describe, expect, it } from 'vitest'
import { AppConfig } from '../../../src/core/config'
import { cycleMode, effortPlan, runningModel, walkEffort } from '../../../src/core/orchestrator/live_changes'
import type { Effort } from '../../../src/core/providers'
import type { ModelEntry } from '../../../src/core/providers/models'
import { liveControls } from '../../../src/core/session'

const LEVELS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const ASTRA: ModelEntry = { id: 'gpt-6-astra', label: 'GPT-6 Astra', efforts: LEVELS, default_effort: 'medium', no_effort: false, is_default: false }
const SMALL: ModelEntry = { id: 'gpt-small', label: 'GPT Small', efforts: ['low', 'medium', 'high'], default_effort: null, no_effort: false, is_default: false }
function codex(): AppConfig {
  const config = settings()
  AppConfig.providerMut(config, 'codex').listed = { at: 1, with_levels: true, models: [ASTRA, SMALL] }
  return config
}

describe('Codex’s effort keys', () => {
  it('go by the levels its model lists', () => {
    const order = ['low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra']
    expect(effortPlan(ASTRA, 'max')).toEqual({ order, target: 'max', own: 'medium', names: ['GPT-6 Astra', 'gpt-6-astra'] })
    expect(effortPlan(ASTRA, 'default')!.target).toBe('medium')
    // The keys do not reach Ultra; the small model has no Max, and names no level of its own.
    expect([effortPlan(ASTRA, 'ultra'), effortPlan(SMALL, 'default'), effortPlan(SMALL, 'max')]).toEqual([null, null, null])
  })

  it('are for the model that runs, which the footer names when it is the agent’s own', () => {
    const provider = AppConfig.provider(codex(), 'codex')
    const running = (model: string, footer: string): string | undefined => runningModel(provider, model, () => ['› fix the build', '', footer])?.id
    const cases: [string, string, string | undefined][] = [
      ['default', '  GPT Small high · 87% context left', 'gpt-small'],
      ['default', '  gpt-6-astra default · ~/repo', 'gpt-6-astra'],
      ['', '  gpt-6-astra persistent', 'gpt-6-astra'],
      ['default', '  GPT Small preview high', undefined],
      ['default', '  ? for shortcuts', undefined],
      ['gpt-small', '  GPT-6 Astra high', 'gpt-small'],
      ['gpt-other', '  GPT-6 Astra high', undefined]
    ]
    for (const [model, footer, id] of cases) expect(running(model, footer), `${model} ${footer}`).toBe(id)
  })

  it('are pressed until the footer shows the level, and no more when it does not follow', async () => {
    const keys = liveControls('codex').effort_keys!
    async function walk(start: string, effort: Effort, follows: boolean): Promise<[boolean, string, string[]]> {
      const plan = effortPlan(ASTRA, effort)!
      let shown = start
      const pressed: string[] = []
      const press = (key: string): void => {
        pressed.push(key === keys.raise ? 'up' : 'down')
        if (!follows) return
        const at = plan.order.includes(shown) ? plan.order.indexOf(shown) : 1
        shown = plan.order[Math.max(0, Math.min(plan.order.length - 1, at + (key === keys.raise ? 1 : -1)))]!
      }
      const reached = await walkEffort({ lines: () => ['› ', '', `  gpt-6-astra ${shown} · ~/repo`], write: press }, keys, plan, 200)
      return [reached, shown, pressed]
    }
    expect(await walk('high', 'max', true)).toEqual([true, 'max', ['up', 'up', 'up']])
    expect(await walk('default', 'low', true)).toEqual([true, 'low', ['down']])
    expect(await walk('xhigh', 'default', true)).toEqual([true, 'medium', ['down', 'down']])
    expect(await walk('medium', 'medium', true)).toEqual([true, 'medium', []])
    expect(await walk('high', 'low', false)).toEqual([false, 'high', ['down']])
  })
})

describe('Claude’s mode key', () => {
  it('is pressed until the footer shows the mode; one round without it is enough', async () => {
    const cycle = liveControls('claude_code').mode_cycle!
    const footers = ['  ? for shortcuts', '  ⏵⏵ accept edits on (shift+tab to cycle)', '  ⏸ plan mode on (shift+tab to cycle)']
    let at = 0
    let pressed = 0
    const term = {
      lines: () => ['❯ ', footers[at]!],
      write: () => {
        pressed++
        at = (at + 1) % footers.length
      }
    }
    expect(await cycleMode(term, cycle, 'plan', 500)).toBe(true)
    expect([at, pressed]).toEqual([2, 2])
    expect(await cycleMode(term, cycle, 'full', 500)).toBe(false)
    expect(pressed).toBeLessThanOrEqual(5)
  })
})

describe('a change in a running session', () => {
  it('is typed once the agent rests, one after the other, and shown at once', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    expect(o.canChangeLive(id)).toEqual({ model: true, effort: true, access: true })
    expect([o.setModel(id, 'opus'), o.setEffort(id, 'high')]).toEqual(['live', 'live'])
    expect(o.run(id)).toMatchObject({ model: 'opus', effort: 'high' })
    expect(screen.typed).toEqual([])
    says({ kind: 'turn_ended' })
    await eventually(() => screen.typed[0]).toBe('/model opus')
    // Nothing else is typed in between.
    o.sendToSession(id, 'go')
    await eventually(() => screen.typed.at(-1)).toBe('go')
    expect(screen.typed).toEqual(['/model opus', '\r', '/effort high', '\r', 'go'])
    expect(itemsOf(o, id).map((item) => item.type)).toEqual(['status', 'status', 'user_message'])
  })

  it('waits for the next start where the agent cannot take it', async () => {
    const o = await open(undefined, codex())
    const { id, run, screen } = addAgent(o, { agent: 'codex' })
    run.info.model = run.proc.model = 'gpt-small'
    screen.show('idle', '› ', '', '  GPT Small low')
    expect(o.canChangeLive(id)).toEqual({ model: false, effort: true, access: false })
    expect(o.setEffort(id, 'max')).toBe('next_resume')
    expect(o.setAccess(id, 'full')).toBe('next_resume')
    // Another model for the next start takes the effort along.
    expect(o.setModel(id, 'gpt-6-astra')).toBe('next_resume')
    expect(o.canChangeLive(id).effort).toBe(false)
    expect(screen.typed).toEqual([])
  })

  it('is not typed over a dialog', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    screen.show('blocked', 'Do you want to proceed?')
    await eventually(() => o.run(id)!.state).toBe('waiting')
    o.setAccess(id, 'plan')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.typed).toEqual([])
  })
})
