import { folder } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import * as pipeline from '../../src/core/pipeline'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { PlanJobs } from '../../src/main/plan/jobs'
import { approve, reviews, takeBack } from '../../src/main/plan/reviews'
import { Folders, planState } from '../../src/main/plan/state'
import type { PlanAsk } from '../../src/shared/plan'

const agent = vi.hoisted(() => ({ asked: [] as string[], reply: (_prompt: string): string | Promise<string> => '' }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))
vi.mock('../../src/core/providers', async (original) => ({
  ...(await original<typeof import('../../src/core/providers')>()),
  complete: async (_settings: unknown, _model: string, prompt: string) => {
    agent.asked.push(prompt)
    return agent.reply(prompt)
  }
}))

const REQUIREMENTS = [
  { id: 'R-001', kind: 'functional', priority: 'must', text: 'Lists free times', acceptance: 'Taken times are left out' },
  { id: 'R-002', kind: 'functional', priority: 'should', text: 'Books a time', acceptance: 'Twice at once fails' }
]
let root = ''
let store: Store
let jobs: PlanJobs
beforeEach(() => {
  root = folder('plan')
  store = new Store(root)
  store.ensure()
  agent.asked = []
  jobs = new PlanJobs(() => store, { get: () => ({ ...AppConfig.default(), default_agent_chosen: true }) } as never, { get: () => ({ new_worktree: true }) } as never)
})
/** Asks, and waits until nothing runs. */
const ask = async (what: PlanAsk): Promise<void> => {
  jobs.add(root, what, null)
  await vi.waitFor(() => expect(jobs.of(root).filter(({ state }) => state !== 'failed')).toEqual([]))
}
const file = (name: string): string => path.join(root, name)

describe('the work of agents on a plan', () => {
  it('says what is missing before it asks an agent', () => {
    expect(() => jobs.add(root, { do: 'requirements' }, null)).toThrow('Describe what you want first')
    expect(() => jobs.add(root, { do: 'tasks' }, null)).toThrow(/requirements/i)
    expect(agent.asked).toEqual([])
  })

  it('does one thing at a time, and each part once', async () => {
    pipeline.saveIntent(store, 'A booking app')
    let running = 0
    agent.reply = async () => {
      expect(++running).toBe(1)
      await new Promise((done) => setTimeout(done, 20))
      running--
      return JSON.stringify(agent.asked.length === 1 ? REQUIREMENTS : [{ question: 'Who uses it?', suggestion: '' }])
    }
    jobs.add(root, { do: 'requirements' }, null)
    jobs.add(root, { do: 'requirements' }, null)
    jobs.add(root, { do: 'questions' }, null)
    expect(jobs.of(root).map(({ part, state }) => `${part} ${state}`)).toEqual(['requirements working', 'intent queued'])
    await vi.waitFor(() => expect(jobs.of(root)).toEqual([]))
    expect(agent.asked).toHaveLength(2)
  })

  it('keeps what went wrong until the next try', async () => {
    pipeline.saveIntent(store, 'A booking app')
    agent.reply = () => Promise.reject(new Error('You have reached your usage limit.'))
    await ask({ do: 'requirements' })
    expect(jobs.of(root)).toMatchObject([{ part: 'requirements', state: 'failed', error: 'You have reached your usage limit.' }])
    agent.reply = () => JSON.stringify(REQUIREMENTS)
    await ask({ do: 'requirements' })
    expect(jobs.of(root)).toEqual([])
    expect(pipeline.requirements(store)).toHaveLength(2)
  })

  it('does not use the answer of a job that was taken off', async () => {
    pipeline.saveIntent(store, 'A booking app')
    let answer = (_reply: string): void => {}
    agent.reply = () => new Promise<string>((done) => { answer = done })
    jobs.add(root, { do: 'requirements' }, null)
    await vi.waitFor(() => expect(agent.asked).toHaveLength(1))
    jobs.drop(root, jobs.of(root)[0]!.id)
    answer(JSON.stringify(REQUIREMENTS))
    await new Promise((done) => setTimeout(done, 20))
    expect(pipeline.requirements(store)).toEqual([])
    expect(reviews(store)).toEqual([])
  })

  it('keeps the first text when an agent fails at the second of several', async () => {
    agent.reply = (prompt) => (/asyncapi/i.test(prompt.slice(0, 600)) ? Promise.reject(new Error('no')) : 'openapi: 3.1.0\ninfo: { title: A, version: 1.0.0 }\npaths: {}\n')
    pipeline.updateState(store, (st) => Object.assign(pipeline.PipelineState.stepMut(st, 'api'), { enabled: true, picks: ['openapi', 'asyncapi'] }))
    await ask({ do: 'step', step: 'api', project: null, from_code: false })
    const [failed] = jobs.of(root)
    expect(failed).toMatchObject({ state: 'failed', items: [{ state: 'done' }, { state: 'failed' }] })
    expect(reviews(store)).toMatchObject([{ part: 'api', made: [{ is_new: true, output: { value: 'contracts/openapi.yaml' } }] }])
  })
})

describe('looking at what an agent did', () => {
  beforeEach(async () => {
    pipeline.saveIntent(store, 'A booking app')
    agent.reply = () => JSON.stringify(REQUIREMENTS)
    await ask({ do: 'requirements' })
    approve(store, reviews(store)[0]!.id)
  })

  it('says what is new, what says something else and what is gone, and puts it back', async () => {
    const before = fs.readFileSync(file('.cosmo/requirements.json'), 'utf8')
    agent.reply = () => JSON.stringify([{ ...REQUIREMENTS[0], text: 'Lists the free times of a doctor' }, { id: 'R-003', kind: 'functional', priority: 'must', text: 'Reminds', acceptance: 'A day before' }])
    await ask({ do: 'requirements' })
    const [review] = reviews(store)
    expect(review).toMatchObject({ part: 'requirements', added: ['R-003'], changed: [{ id: 'R-001', text: 'Lists free times' }], removed: [{ id: 'R-002' }], touched: false })
    pipeline.updateRequirements(store, (all) => void (all[0]!.text = 'By hand'))
    expect(reviews(store)[0]!.touched).toBe(true)
    expect(takeBack(store, review!.id)).toEqual(['.cosmo/requirements.json'])
    expect(fs.readFileSync(file('.cosmo/requirements.json'), 'utf8')).toBe(before)
    expect(reviews(store)).toEqual([])
  })

  it('takes back the tasks it wrote, but none that somebody works on', async () => {
    agent.reply = () => JSON.stringify([{ title: 'Model', detail: '', requirements: ['R-001'] }, { title: 'Page', detail: '', requirements: ['R-002'], after: ['Model'] }])
    const mine = tasks.add(store, tasks.Task.new_('Mine', ''))
    await ask({ do: 'tasks' })
    const [review] = reviews(store)
    expect(review!.added).toHaveLength(2)
    tasks.update(store, (all) => void (all.find(({ title }) => title === 'Model')!.status = 'doing'))
    takeBack(store, review!.id)
    expect(tasks.load(store).map(({ title }) => title).sort()).toEqual(['Mine', 'Model'])
    expect(mine.id).toBeTruthy()
  })

  it('takes a document away that was not there before', async () => {
    agent.reply = () => 'openapi: 3.1.0\ninfo: { title: A, version: 1.0.0 }\npaths: {}\n'
    pipeline.updateState(store, (st) => Object.assign(pipeline.PipelineState.stepMut(st, 'api'), { enabled: true, picks: ['openapi'] }))
    await ask({ do: 'step', step: 'api', project: null, from_code: false })
    expect((await planState(store, new Folders())).steps.find(({ id }) => id === 'api')).toMatchObject({ on: true, fresh: 'up_to_date' })
    takeBack(store, reviews(store)[0]!.id)
    expect(fs.existsSync(file('contracts/openapi.yaml'))).toBe(false)
    expect((await planState(store, new Folders())).steps.find(({ id }) => id === 'api')).toMatchObject({ on: true, fresh: 'new', ran_at: 0 })
  })
})
