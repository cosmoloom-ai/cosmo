import fs from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { Seat } from '../../src/core/crew'
import * as missions from '../../src/core/missions'
import { type Attempt, Mission, type Step } from '../../src/core/missions'
import { sharedPath } from '../../src/core/missions/plan'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const { progress, problems, brief } = missions
const { advance, stateOf } = progress
const seat = (agent: Seat['agent']): Seat => ({ ...Seat.default(), agent })

const step = (id: string, more: Partial<Step> = {}): Step => ({ ...missions.Step.from({ id, title: `Step ${id}`, brief: `Do ${id}.` }), checks: ['npm test'], ...more })
const mission = (steps: Step[], more: Partial<Mission> = {}): Mission => ({ ...Mission.new_('Discount codes', 'Codes at checkout', 'main'), steps, state: 'running', review: 'none', ...more })
const kinds = (m: Mission) => problems(m).map((p) => p.kind)
const states = (m: Mission) => Object.fromEntries(m.steps.map((s) => [s.id, stateOf(m, s)]))
const last = (s: Step): Attempt => s.attempts.at(-1)!
const ok = [{ command: 'npm test', ok: true, output: '' }]
const bad = [{ command: 'npm test', ok: false, output: '1 failed: total below zero\n' }]

/** Does what `advance` asks for, as an app whose agents all succeed; `only` stops at other kinds. Returns what was done. */
function carryOut(m: Mission, only?: string[]): string[] {
  return advance(m)
    .filter((action) => !only || only.includes(action.do))
    .map(({ do: what, step: s, attempt }) => {
      if (what === 'start') {
        progress.started(attempt, `run-${attempt.id}`)
        progress.placed(attempt, `/work/${s.id}`, `cosmo/${s.id}`)
      }
      if (what === 'tell') attempt.message = null
      if (what === 'check') progress.checked(m, s, attempt, ok)
      if (what === 'review') attempt.review_run = `review-${attempt.id}`
      if (what === 'merge') progress.merged(attempt)
      if (what === 'close') attempt.closed = true
      return `${what} ${s.id}`
    })
}
/** The agent reports; without checks of its own a step is through them at once. */
const report = (m: Mission, s: Step, said = 'done') => {
  progress.reported(s, last(s), true, said)
  if (s.checks.length === 0) progress.checked(m, s, last(s), [])
}

describe('a plan', () => {
  it('that cannot start says why', () => {
    expect(kinds(mission([]))).toEqual(['no_steps'])
    expect(kinds(mission([step('a'), step('a')]))).toContain('same_id')
    expect(kinds(mission([step('')]))).toContain('no_id')
    expect(problems(mission([step('a', { brief: ' ', needs: ['x'] }), step('b')]))).toEqual([
      { kind: 'no_brief', blocks: true, steps: ['a'] },
      { kind: 'unknown_need', blocks: true, steps: ['a'], detail: 'x' }
    ])
    const circle = mission([step('a', { needs: ['c'] }), step('b', { needs: ['a'] }), step('c', { needs: ['b'] }), step('d')], { state: 'plan' })
    expect(problems(circle)).toEqual([{ kind: 'circle', blocks: true, steps: ['a', 'b', 'c'] }])
    expect(() => progress.approve(circle)).toThrow('circle')
    expect(circle.state).toBe('plan')
    // The goal says it.
    expect(problems(mission([step('a', { brief: '' })]))).toEqual([])
  })

  it('tells of steps that would have to wait for each other’s files, and of steps nobody checks', () => {
    const m = mission([step('a', { owns: ['src/cart'] }), step('b', { owns: ['src/cart/total.ts'] }), step('c', { owns: ['./src/cart/'], needs: ['b'], checks: [] })])
    expect(problems(m)).toEqual([
      { kind: 'no_checks', blocks: false, steps: ['c'] },
      { kind: 'shared_files', blocks: false, steps: ['a', 'b'], detail: 'src/cart/total.ts' },
      { kind: 'shared_files', blocks: false, steps: ['a', 'c'], detail: 'src/cart' }
    ])
  })

  it.each([
    [['src/api/**'], ['src/api/cart.ts'], 'src/api/cart.ts'],
    [['src/*.ts'], ['src/web'], 'src/web'],
    [['src/cart'], ['src/cart-page'], null],
    [['.'], ['docs'], 'docs'],
    [['a\\b'], ['a/b'], 'a/b'],
    [[], ['src'], null]
  ])('%j and %j share %s', (a, b, shared) => {
    expect(sharedPath(a, b)).toBe(shared)
    expect(sharedPath(b, a)).toBe(shared)
  })
})

describe('steps', () => {
  it('start when what they need is merged, side by side up to the limit, and the mission ends by itself', () => {
    const [api, web, mail, docs] = [step('api'), step('web', { needs: ['api'] }), step('mail', { needs: ['api'] }), step('docs')]
    const m = mission([docs, web, mail, api], { limits: { parallel: 2, rounds: 2, fixes: 2, tokens: null } })
    expect(carryOut(m).sort()).toEqual(['start api', 'start docs'])
    expect(states(m)).toEqual({ docs: 'working', web: 'waiting', mail: 'waiting', api: 'working' })
    expect(advance(m)).toEqual([])

    report(m, api)
    expect(carryOut(m)).toEqual(['check api'])
    expect(carryOut(m)).toEqual(['merge api'])
    // One place is free: `docs` still works.
    expect(carryOut(m).sort()).toEqual(['close api', 'start web'])
    report(m, docs)
    expect(carryOut(m).sort()).toEqual(['check docs', 'start mail'])
    for (const s of [web, mail]) report(m, s)
    for (let i = 0; i < 9 && m.state === 'running'; i++) carryOut(m)
    expect(m.state).toBe('done')
    expect(advance(m).map((a) => a.do)).toEqual(m.steps.some((s) => !last(s).closed) ? ['close'] : [])
  })

  it('with most behind them go first', () => {
    const m = mission([step('docs'), step('mail', { needs: ['api'] }), step('web', { needs: ['mail'] }), step('api')], { limits: { parallel: 1, rounds: 1, fixes: 0, tokens: null } })
    expect(carryOut(m)).toEqual(['start api'])
  })

  it('that change the same files never run at the same time', () => {
    const [a, b] = [step('a', { owns: ['src/cart'] }), step('b', { owns: ['src/cart/**'] })]
    const m = mission([a, b])
    expect(carryOut(m)).toEqual(['start a'])
    report(m, a)
    carryOut(m)
    expect(stateOf(m, b)).toBe('ready')
    expect(carryOut(m)).toEqual(['merge a'])
    expect(carryOut(m).sort()).toEqual(['close a', 'start b'])
  })

  it('are merged one at a time', () => {
    const [a, b] = [step('a', { checks: [] }), step('b', { checks: [] })]
    const m = mission([a, b])
    carryOut(m)
    for (const s of [a, b]) report(m, s)
    expect(advance(m).map((x) => `${x.do} ${x.step.id}`)).toEqual(['merge a'])
  })

  it('are asked for again after a restart, until they are done', () => {
    const m = mission([step('a')])
    expect(advance(m).map((x) => x.do)).toEqual(['start'])
    const reopened = Mission.from(JSON.parse(JSON.stringify(m)))
    expect(reopened).toEqual(m)
    expect(advance(reopened).map((x) => x.do)).toEqual(['start'])
    expect(reopened.steps[0]!.attempts).toHaveLength(1)
  })
})

describe('work that is not right', () => {
  it('goes back to the same agent with what failed, then to a new attempt, then to the user', () => {
    const a = step('a')
    const m = mission([a], { limits: { parallel: 3, rounds: 2, fixes: 1, tokens: null } })
    const failOnce = () => {
      report(m, a)
      progress.checked(m, a, last(a), bad)
    }
    carryOut(m)
    failOnce()
    expect(last(a)).toMatchObject({ phase: 'working', fixes: 1, message: expect.stringContaining('$ npm test\n1 failed: total below zero') })
    expect(carryOut(m)).toEqual(['tell a'])
    failOnce()
    expect(last(a)).toMatchObject({ phase: 'failed', why: expect.stringContaining('total below zero') })
    expect(carryOut(m).sort()).toEqual(['close a', 'start a'])
    expect(a.attempts.map((x) => x.round)).toEqual([1, 2])
    expect(brief(m, a, last(a))).toContain('## What went wrong before\n\n- These checks failed')

    for (let i = 0; i < 2; i++) failOnce()
    expect(stateOf(m, a)).toBe('stuck')
    expect(progress.questions(m)).toEqual([{ kind: 'stuck', step: a }])
    expect(carryOut(m)).toEqual(['close a'])
    progress.retry(m, a, 'Round down, not up.', [seat('codex')])
    expect(carryOut(m)).toEqual(['start a'])
    expect(last(a)).toMatchObject({ round: 3, seat: { agent: 'codex' } })
    expect(brief(m, a, last(a))).toContain('- Round down, not up.')
    expect(() => progress.retry(m, a)).toThrow('stuck')
  })

  it('is never taken for done when the agent just ended', () => {
    const a = step('a', { checks: [] })
    const m = mission([a])
    carryOut(m)
    progress.exited(a, last(a), false)
    expect(last(a)).toMatchObject({ phase: 'failed', why: 'The agent ended without a report.' })
    // A late word from it changes nothing.
    report(m, a)
    expect(last(a).phase).toBe('failed')
  })

  it('comes back when it does not fit on the mission’s branch', () => {
    const a = step('a', { checks: [] })
    const m = mission([a])
    carryOut(m)
    report(m, a)
    progress.notMerged(m, a, last(a), 'CONFLICT src/cart.ts')
    expect(last(a)).toMatchObject({ phase: 'working', message: expect.stringMatching(/`cosmo\/discount-codes`[^]*CONFLICT src\/cart\.ts/) })
  })

  it('found by the reviewer goes back; a reviewer without a verdict leaves it to the user', () => {
    const a = step('a')
    const m = mission([a], { review: 'agent', reviewer: seat('codex') })
    const toReview = () => {
      report(m, a)
      carryOut(m)
      expect(carryOut(m)).toEqual(['review a'])
    }
    carryOut(m)
    toReview()
    expect(progress.ofRun(m, last(a).review_run!)).toMatchObject({ step: a, reviews: true })
    progress.reviewed(m, a, last(a), false, 'The total can go below zero.')
    expect(last(a).message).toContain('below zero')
    carryOut(m)
    toReview()
    progress.exited(a, last(a), true)
    expect(stateOf(m, a)).toBe('choose')
  })
})

describe('a review only of large changes', () => {
  const reviewed = (sizes: (number | null)[], more: Partial<Mission> = {}): string[] => {
    const a = step('a')
    const m = mission([a], { review: 'large', reviewer: seat('claude_code'), ...more })
    carryOut(m)
    for (const size of sizes) {
      if (last(a).phase === 'reviewing') progress.reviewed(m, a, last(a), false, 'Not yet.')
      carryOut(m, ['tell'])
      report(m, a)
      advance(m)
      progress.checked(m, a, last(a), ok, size)
    }
    return [last(a).phase]
  }
  it('looks at those, and at what it sent back once', () => {
    expect([reviewed([30]), reviewed([399]), reviewed([400]), reviewed([900, 20])]).toEqual([['merging'], ['merging'], ['reviewing'], ['reviewing']])
  })
  it('leaves nothing unseen when nobody can tell the size, or nobody is there to look', () => {
    expect([reviewed([null]), reviewed([30], { reviewer: null })]).toEqual([['reviewing'], ['passed']])
  })
})

describe('the user', () => {
  it('has the last word on each step, and can ask for changes as often as they like', () => {
    const a = step('a', { checks: [] })
    const m = mission([a], { review: 'user', state: 'plan', limits: { parallel: 1, rounds: 1, fixes: 0, tokens: null } })
    expect(advance(m)).toEqual([])
    expect(progress.questions(m)).toEqual([{ kind: 'plan', step: null }])
    progress.approve(m)
    carryOut(m)
    expect(() => progress.choose(a, last(a))).toThrow('passed')
    for (let i = 0; i < 3; i++) {
      report(m, a)
      expect(progress.questions(m)).toEqual([{ kind: 'choose', step: a }])
      progress.askForChanges(last(a), 'Shorter names, please.')
      expect(carryOut(m)).toEqual(['tell a'])
    }
    report(m, a)
    expect(advance(m)).toEqual([])
    progress.choose(a, last(a))
    expect(carryOut(m)).toEqual(['merge a'])
  })

  it('picks the winner of a race, even when Cosmo merges the rest by itself', () => {
    const a = step('a', { seats: [seat('claude_code'), seat('codex'), seat('opencode')] })
    const m = mission([a, step('b')], { limits: { parallel: 2, rounds: 1, fixes: 0, tokens: null } })
    // Three agents are more than the limit: the race has the place to itself.
    expect(carryOut(m)).toEqual(['start a', 'start a', 'start a'])
    const [one, two, three] = a.attempts as [Attempt, Attempt, Attempt]
    progress.reported(a, one, true, 'one')
    progress.reported(a, two, true, 'two')
    progress.reported(a, three, false, 'I have no access to the shop.')
    expect(carryOut(m, ['check'])).toEqual(['check a', 'check a'])
    expect([stateOf(m, a), three.phase, three.why]).toEqual(['choose', 'failed', 'I have no access to the shop.'])
    progress.choose(a, two)
    expect([one.phase, two.phase]).toEqual(['lost', 'merging'])
  })

  it('is asked before more tokens go than they allowed', () => {
    const [a, b] = [step('a', { checks: [] }), step('b', { needs: ['a'] })]
    const m = mission([a, b], { limits: { parallel: 1, rounds: 1, fixes: 0, tokens: 1000 } })
    carryOut(m)
    last(a).tokens = { input: 100, output: 200, cache_read: 600, cache_write: 99 }
    report(m, a)
    expect(carryOut(m)).toEqual(['merge a'])
    last(a).tokens.output++
    expect(carryOut(m)).toEqual(['close a'])
    expect([m.state, progress.spent(m), progress.questions(m)]).toEqual(['paused', 1000, [{ kind: 'budget', step: null }]])
    Object.assign(m, { state: 'running', limits: { ...m.limits, tokens: 2000 } })
    expect(carryOut(m)).toEqual(['start b'])
  })

  it('can pause, go on without a step, and stop', () => {
    const [a, b, c] = [step('a'), step('b', { needs: ['a'] }), step('c')]
    const m = mission([a, b, c], { limits: { parallel: 1, rounds: 1, fixes: 0, tokens: null } })
    carryOut(m)
    m.state = 'paused'
    progress.drop(a)
    // What ended is closed, nothing new begins.
    expect(carryOut(m)).toEqual(['close a'])
    m.state = 'running'
    expect(carryOut(m)).toEqual(['start b'])
    progress.stop(m)
    expect([m.state, last(b).phase]).toEqual(['stopped', 'lost'])
    expect(carryOut(m)).toEqual(['close b'])
    expect(progress.questions(m)).toEqual([])
  })
})

it('an agent is told its own part, what it builds on, and whose files to leave alone', () => {
  const [api, web, mail] = [step('api', { checks: [] }), step('web', { needs: ['api'], owns: ['src/web'] }), step('mail', { owns: ['src/mail'] })]
  const m = mission([api, web, mail])
  carryOut(m)
  report(m, api, 'Codes live in src/discounts.ts.')
  carryOut(m)
  carryOut(m)
  const text = brief(m, web, last(web))
  for (const part of ['# Step web', 'Codes at checkout', 'Do web.', '- `src/web`', '- `src/mail` (Step mail)', '- Step api: Codes live in src/discounts.ts.', '- `npm test`', '`cosmo/web`', 'cosmo done']) expect(text).toContain(part)
  expect(text).not.toContain('Do mail.')
  expect(text).not.toContain('What went wrong')
})

describe('the session that wrote the plan', () => {
  it('does the first step itself, never one that agents race for, nor a second try', () => {
    const [api, web] = [step('api'), step('web')]
    const m = mission([api, web], { planner: 'r-1' })
    advance(m)
    expect([last(api).by_planner, last(web).by_planner]).toEqual([true, false])
    m.plan_tokens.input = 500
    progress.takenOn(m, last(api), { id: 'r-1', cwd: '/work/plan', branch: 'cosmo/plan' }, 'Go on.')
    expect([last(api).runs, last(api).message, m.plan_tokens.input]).toEqual([['r-1'], 'Go on.', 0])
    expect(advance(m).filter(({ step: s }) => s === api).map((action) => action.do)).toEqual(['tell'])
    last(api).message = null
    progress.reported(api, last(api), false, 'I cannot.')
    advance(m)
    expect([api.attempts.length, last(api).by_planner]).toEqual([2, false])

    const race = step('race', { seats: [seat('codex'), seat('claude_code')] })
    advance(mission([race], { planner: 'r-1' }))
    expect(race.attempts.map(({ by_planner }) => by_planner)).toEqual([false, false])
  })

  it('and whoever works alone hear the goal as the user wrote it', () => {
    const goal = 'Codes at checkout.\n\nThey have to work together with gift cards.'
    const alone = mission([step('work', { brief: '' })], { goal })
    advance(alone)
    const [only] = alone.steps
    for (const text of [brief(alone, only!, last(only!)), missions.reviewBrief(alone, only!, last(only!))]) {
      expect(text).toContain(goal)
      expect(text).not.toContain('larger piece of work')
    }
    expect(missions.goOn(alone, only!, last(only!))).toContain('all that the goal asks for')
    const both = mission([step('api'), step('web', { owns: ['src/web'] })], { goal })
    advance(both)
    const text = missions.goOn(both, both.steps[0]!, last(both.steps[0]!))
    for (const part of ['`api` (Step api) yourself', 'Do api.', '- `src/web` (Step web)', '- `npm test`']) expect(text).toContain(part)
  })
})

describe('the files', () => {
  const temp = useTemp()
  let store: Store
  beforeEach(() => void (store = new Store(temp.at('shop'))))

  it('hold one mission each; a damaged one hides no other', () => {
    expect(missions.load(store)).toEqual([])
    const [one, two] = [mission([step('a')], { created: 1 }), mission([step('b')], { created: 2 })]
    for (const m of [one, two]) missions.add(store, m)
    expect(missions.load(store)).toEqual([two, one])
    missions.edit(store, one.id, (m) => void (m.title = 'New'))
    expect(missions.get(store, one.id)).toMatchObject({ title: 'New', steps: one.steps })
    fs.writeFileSync(store.path(`missions/${two.id}.json`), '{"id": 7}')
    expect(missions.load(store).map((m) => m.id)).toEqual([one.id])
    missions.remove(store, one.id)
    expect(missions.get(store, one.id)).toBeNull()
    for (const id of ['../tasks', 'm-none']) expect(() => missions.edit(store, id, () => {})).toThrow('no mission')
  })

  it('of a newer Cosmo start nothing by themselves', () => {
    expect(Mission.from({ ...mission([]), state: 'dreaming' }).state).toBe('paused')
  })
})
