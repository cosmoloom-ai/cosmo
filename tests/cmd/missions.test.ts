import { cosmo, usePlace } from './run'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import type { Mission } from '../../src/core/missions'

const place = usePlace()
beforeEach(() => fs.mkdirSync(path.join(place.root, '.cosmo'), { recursive: true }))

const PLAN = { steps: [
  { id: 'codes', title: 'Discount codes', brief: 'Make codes.', owns: ['./src/discounts/'], checks: ['npm test'] },
  { id: 'cart', title: 'Codes in the cart', brief: 'Use them.', owns: ['src/cart'], needs: ['codes'] }
] }
const json = async (...args: string[]): Promise<Mission> => JSON.parse((await cosmo(['--json', 'mission', ...args])).out) as Mission
const make = async (): Promise<string> => (await json('new', 'Customers can use discount codes')).id
const plan = (id: string, value: unknown) => cosmo(['mission', 'plan', id], { stdin: typeof value === 'string' ? value : JSON.stringify(value) })

describe('cosmo mission', () => {
  it('makes one from a goal, takes its plan, and shows it', async () => {
    const id = await make()
    expect((await cosmo(['mission'])).out).toBe(`${id}  plan     0/0    Customers can use discount codes\n`)
    expect(await plan(id, PLAN)).toMatchObject({ code: 0, out: '2 steps in the plan of Customers can use discount codes.\nnote: `cart` has no check: Cosmo cannot tell whether its work is right\nIt can start. The user reads it and starts it.\n' })
    const shown = (await cosmo(['mission', 'show', id])).out
    for (const part of ['codes  ready  Discount codes', 'owns    src/discounts\n', 'check   npm test', 'cart  waiting  Codes in the cart', 'after   codes']) expect(shown).toContain(part)
  })

  it('takes the agent, its model, effort and permission, for the review too; an agent cannot say what agents may do', async () => {
    const seat = { agent: 'claude_code', model: 'claude-opus-5-6', effort: 'high', permission: 'full' }
    const flags = ['--agent', 'claude', '--model', seat.model, '--effort', 'high', '--permission', 'full', '--review', 'agent']
    expect(await json('new', 'Codes', ...flags)).toMatchObject({ seat, review: 'agent', reviewer: seat })
    expect(await json('new', 'Codes', '--review', 'large')).toMatchObject({ review: 'large', reviewer: { agent: 'claude_code' } })
    expect(await cosmo(['mission', 'new', 'Codes', '--permission', 'everything'])).toMatchObject({ code: 2, err: expect.stringContaining('plan, auto, full') })
    expect(await cosmo(['mission', 'new', 'Codes', '--effort', '--x'])).toMatchObject({ code: 2 })
    process.env.COSMO_RUN_ID = 'r-1'
    expect(await cosmo(['mission', 'new', 'Codes', '--permission', 'full'])).toMatchObject({ code: 1, err: expect.stringContaining('only the user can') })
    delete process.env.COSMO_RUN_ID
  })

  it('says what is wrong with a plan, and what of it blocks', async () => {
    const id = await make()
    const { out } = await plan(id, { steps: [{ id: 'a', title: 'A', brief: 'x', needs: ['b', 'zz'] }, { id: 'b', title: 'B', needs: ['a'], brief: 'x' }, { title: 'No brief here' }] })
    for (const said of ['must be fixed: `a` needs `zz`, which is not a step', 'must be fixed: `a`, `b` wait for each other', 'must be fixed: `no-brief-here` has no brief', 'It cannot start like this.']) expect(out).toContain(said)
    expect((await plan(id, 'steps: none')).err).toContain('the plan is not valid JSON')
    expect((await plan(id, { steps: [{ id: 'a', brief: 'x', owns: ['../other'] }] })).err).toContain('outside the repository')
    expect((await plan(id, { steps: [{ id: 'a', brief: 'x', agents: ['claud'] }] })).err).toContain('no agent is called `claud`')
  })

  it('takes a plan for one agent without a file; the goal says what to do', async () => {
    const id = await make()
    const { code, out } = await cosmo(['mission', 'plan', id, '--alone', '--check', 'npm test', '--check', 'npm run lint'])
    expect([code, out]).toEqual([0, '1 step in the plan of Customers can use discount codes.\nIt can start. The user reads it and starts it.\n'])
    expect((await json('show', id)).steps).toMatchObject([{ id: 'work', title: 'Customers can use discount codes', brief: '', checks: ['npm test', 'npm run lint'] }])
    for (const wrong of [['--alone', '--file', 'plan.json'], ['--file', 'plan.json', '--check', 'npm test']]) expect(await cosmo(['mission', 'plan', id, ...wrong])).toMatchObject({ code: 2, err: expect.stringContaining('--alone') })
  })

  it('takes nothing from a plan that only happens while it is carried out', async () => {
    const id = await make()
    await plan(id, { steps: [{ id: 'a', brief: 'x', granted: 9, dropped: true, notes: ['n'], attempts: [{ id: 'a-1', phase: 'merged' }], seats: [{ agent: 'codex', permission: 'full' }], agents: ['codex', 'claude'] }] })
    const [step] = (await json('show', id)).steps
    expect(step).toMatchObject({ granted: 0, dropped: false, notes: [], attempts: [] })
    expect(step!.seats.map(({ agent, permission }) => [agent, permission])).toEqual([['codex', 'cli'], ['claude_code', 'cli']])
  })

  it('is started, and decided on, by the user only', async () => {
    const id = await make()
    await plan(id, PLAN)
    process.env.COSMO_RUN_ID = 'r-1'
    for (const words of [['start', id], ['stop', id], ['accept', id, 'codes'], ['revise', id, 'codes', 'more'], ['retry', id, 'codes'], ['drop', id, 'codes']]) {
      expect(await cosmo(['mission', ...words]), words[0]).toMatchObject({ code: 1, err: expect.stringContaining('only the user can') })
    }
    expect((await json('show', id)).state).toBe('plan')
    delete process.env.COSMO_RUN_ID

    expect((await cosmo(['mission', 'start', id])).err).toContain('Trust this folder first')
    workspace_trust.setTrusted(place.root, true)
    expect((await cosmo(['mission', 'start', id])).err).toContain('needs a git repository')
    const git = (...args: string[]): Buffer => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: place.root })
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    expect(await cosmo(['mission', 'start', id])).toMatchObject({ code: 0, out: expect.stringContaining('while the app is open') })
    expect(await json('show', id)).toMatchObject({ state: 'running', base: 'main' })
    expect((await plan(id, PLAN)).err).toContain('its plan stays as it is')
    await cosmo(['mission', 'pause', id])
    expect((await json('show', id)).state).toBe('paused')
    await cosmo(['mission', 'resume', id])
    expect((await json('stop', id)).state).toBe('stopped')
  })
})
