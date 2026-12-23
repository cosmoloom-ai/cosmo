import { addAgent, eventually, open, runOf, sessionsOf, stateOf } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import * as crews from '../../../src/core/crew'
import { Crew, Limits, Seat } from '../../../src/core/crew'
import { RunSpec, type Orchestrator } from '../../../src/core/orchestrator'
import * as inbox from '../../../src/core/inbox'

const spawn = (o: Orchestrator, from: string, to: string, body = 'help'): void =>
  bus.post(o.workspace.store, { ...bus.Envelope.new_('spawn', 'lead', body), from_run: from, to })
const children = (o: Orchestrator, id: string) => sessionsOf(o).children(runOf(o, id))
const launched = (o: Orchestrator, id: string): number => children(o, id).filter((run) => run.proc.launched).length

describe('helpers', () => {
  it('outside a crew share a new crew’s limit under one top session; a helper at rest frees its place', async () => {
    const o = await open()
    const most = Limits.default().max_parallel
    const top = addAgent(o, { state: 'working' })
    const helpers = Array.from({ length: most }, () => addAgent(o, { parent: top.id, state: 'working' }))
    spawn(o, top.id, 'codex')
    await eventually(() => children(o, top.id)).toHaveLength(most + 1)
    expect(launched(o, top.id)).toBe(most)
    // Another session's helpers have places of their own, and a session of the user's is never held back.
    const other = addAgent(o, { state: 'working' })
    spawn(o, other.id, 'codex')
    await eventually(() => launched(o, other.id)).toBe(1)
    expect(runOf(o, o.start({ ...RunSpec.default(), title: 'mine', plain: true })).proc.launched).toBe(true)
    helpers[0]!.says({ kind: 'turn_ended' })
    await eventually(() => launched(o, top.id)).toBe(most + 1)
  })

  it('can always start one of their own: those that wait for it hold no place', async () => {
    const o = await open()
    const top = addAgent(o, { state: 'working' })
    const chain = [top]
    for (let i = 0; i < Limits.default().max_parallel; i++) chain.push(addAgent(o, { parent: chain.at(-1)!.id, state: 'working' }))
    spawn(o, chain.at(-1)!.id, 'codex')
    await eventually(() => launched(o, chain.at(-1)!.id)).toBe(1)
  })

  it('start one after the other when many are asked for at once', async () => {
    const o = await open()
    const crew = { ...Crew.default(), members: [{ ...Seat.default(), role: 'coder' }], limits: { max_parallel: 2, max_minutes: 0 } }
    crews.upsert(o.workspace.store, crew)
    const lead = addAgent(o, { crew_id: crew.id, is_leader: true, state: 'working' })
    for (let i = 0; i < 4; i++) spawn(o, lead.id, 'coder', `part ${i}`)
    await eventually(() => children(o, lead.id)).toHaveLength(4)
    expect(launched(o, lead.id)).toBe(2)
  })

  it('get no more permission than the one that starts them has', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    lead.run.spec.seat.permission = 'plan'
    spawn(o, lead.id, 'claude')
    await eventually(() => children(o, lead.id)).toHaveLength(1)
    const [helper] = children(o, lead.id)
    expect(helper!.info).toMatchObject({ permission: 'plan', parent: lead.id, role: 'claude', cwd: o.workspace.root })
    expect(helper!.spec.prompt).toContain('cosmo done')
  })

  it('that nobody knows are told to the user', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    spawn(o, lead.id, 'nobody')
    await eventually(() => inbox.load(o.workspace.store).map((item) => item.title)).toEqual(['Unknown recipient: nobody'])
  })

  it('report to the session that started them while it lives, else to the user', async () => {
    const o = await open()
    const { store } = o.workspace
    const lead = addAgent(o, { state: 'working' })
    const helper = addAgent(o, { parent: lead.id, state: 'working' })
    const done = (body: string): void => bus.post(store, { ...bus.Envelope.new_('done', 'claude', body), from_run: helper.id })
    done('helped')
    await eventually(() => bus.hasUnread(store, lead.id)).toBe(true)
    expect(bus.takeMailbox(store, lead.id)).toMatchObject([{ kind: 'done', body: 'helped', from_run: helper.id }])
    expect(inbox.load(store)).toEqual([])
    // Its turn goes on: a report is not the end of it.
    expect(stateOf(o, helper.id)).toBe('working')
    o.stop(lead.id)
    done('helped again')
    await eventually(() => inbox.load(store)).toMatchObject([{ kind: 'report', body: 'helped again', run_id: helper.id }])
  })
})

describe('a crew’s time limit', () => {
  it('counts the time its runs work, and ends no other session', async () => {
    const o = await open()
    const hour = 3_600_000
    const crew = { ...Crew.default(), limits: { max_parallel: 3, max_minutes: 1 } }
    crews.upsert(o.workspace.store, crew)
    const alone = addAgent(o, { state: 'working' })
    const slow = addAgent(o, { state: 'working', crew_id: crew.id })
    const waits = addAgent(o, { state: 'waiting', crew_id: crew.id })
    for (const { run } of [alone, slow, waits]) run.info.started -= 10 * 3600
    alone.run.proc.worked = 10 * hour
    slow.run.proc.worked = 30_000
    waits.run.proc.worked = 61_000
    waits.screen.show('blocked')
    await eventually(() => stateOf(o, waits.id)).toBe('waiting')
    o.tick()
    expect([alone, slow, waits].map(({ id }) => stateOf(o, id))).toEqual(['working', 'working', 'waiting'])
    slow.run.proc.worked = 61_000
    o.tick()
    expect([alone, slow, waits].map(({ id }) => stateOf(o, id))).toEqual(['working', 'stopped', 'waiting'])
    expect(await o.log(slow.id)).toContainEqual(expect.stringContaining('Time limit'))
  })
})
