import { addAgent, eventually, itemsOf, open, settle, stateOf } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import type { Notice } from '../../../src/core/attention'

const status = (from: string, body: string): bus.Envelope => ({ ...bus.Envelope.new_('status', 'lead', body), from_run: from })

describe('a turn', () => {
  it('ends with the agent’s word, whatever its footer shows', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o)
    screen.show('working')
    says({ kind: 'turn_started' })
    await eventually(() => stateOf(o, id)).toBe('working')
    says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, id)).toBe('idle')
  })

  it('that failed is over, says why, and keeps the queue out of the same failure', async () => {
    const o = await open()
    const { id, says } = addAgent(o, { state: 'working' })
    o.sendFromChat(id, 'next', false)
    says({ kind: 'turn_failed', value: 'API Error: overloaded' })
    await eventually(() => stateOf(o, id)).toBe('idle')
    expect(itemsOf(o, id)).toContainEqual({ type: 'error', text: 'API Error: overloaded' })
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: true })
    says({ kind: 'turn_started' })
    expect(o.chat(id)!.queue_paused).toBe(false)
  })

  it('goes on through a quiet moment, and is over when its prompt stays', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o, { state: 'working' })
    screen.quiet = 200
    screen.show('idle')
    await eventually(() => run.proc.shows_idle).not.toBeNull()
    expect(stateOf(o, id)).toBe('working')
    // Stopped with Esc: no word of it, and a status line that keeps the terminal busy, but the prompt has shown for 6 seconds.
    run.proc.shows_idle = performance.now() - 6000
    o['follower'].wake(run)
    await eventually(() => stateOf(o, id)).toBe('idle')
  })

  it('waits for the user while a dialog is on the screen', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    screen.show('blocked', 'Do you want to proceed?', '❯ 1. Yes')
    await eventually(() => o.run(id)).toMatchObject({ state: 'waiting', screen_prompt: true })
    screen.show('working', '✻ Pondering…')
    await eventually(() => o.run(id)).toMatchObject({ state: 'working', screen_prompt: false, last_line: '✻ Pondering…' })
  })

  it('begins with a typed message: no moment of rest, and no notice of an end that was none', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o)
    const notices: Notice[] = []
    const states: string[] = []
    o.on('notice', (notice) => notices.push(notice))
    o.on('run', () => states.push(stateOf(o, id)))
    o.sendToSession(id, 'go')
    expect(screen.typed).toEqual(['go'])
    expect(stateOf(o, id)).toBe('working')
    // The screen still shows the agent at rest for a moment.
    screen.show('idle')
    await settle()
    says({ kind: 'turn_started' })
    screen.show('working')
    await settle()
    expect(new Set(states)).toEqual(new Set(['working']))
    expect(notices).toEqual([])
    says({ kind: 'turn_ended' })
    await eventually(() => notices).toEqual([{ run_id: id, kind: 'finished', on_screen: false, focused: true }])
    expect(o.run(id)!.unseen).toBe(true)
    o.setViewing(id, true)
    expect(o.run(id)!.unseen).toBe(false)
  })
})

describe('waiting', () => {
  it('for another agent lasts until the wait is over, however it ended', async () => {
    const o = await open()
    const { id, run, says } = addAgent(o, { state: 'working' })
    const { store } = o.workspace
    bus.post(store, status(id, 'waiting 60'))
    await eventually(() => stateOf(o, id)).toBe('waiting_on_agent')
    // Interrupted: the turn ended, and `cosmo wait` with it.
    says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, id)).toBe('idle')
    // Killed: it never says that it goes on, but its own time is over.
    says({ kind: 'turn_started' })
    bus.post(store, status(id, 'waiting 60'))
    await eventually(() => stateOf(o, id)).toBe('waiting_on_agent')
    run.proc.wait_until = performance.now() - 1
    o['follower'].wake(run)
    await eventually(() => stateOf(o, id)).not.toBe('waiting_on_agent')
    // Without a time it lasts until the agent goes on.
    says({ kind: 'turn_started' })
    bus.post(store, status(id, 'waiting'))
    await eventually(() => stateOf(o, id)).toBe('waiting_on_agent')
    bus.post(store, status(id, 'working'))
    await eventually(() => stateOf(o, id)).toBe('working')
  })

  it('for helpers holds a session at rest only while one of them works', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = addAgent(o, { state: 'working', parent: lead.id })
    lead.says({ kind: 'turn_ended' })
    await eventually(() => o.run(lead.id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['claude'] })
    helper.says({ kind: 'turn_ended' })
    await eventually(() => o.run(lead.id)).toMatchObject({ state: 'idle', waiting_for: [] })
  })
})

describe('an agent that starts', () => {
  it('is ready as soon as its prompt is on the screen, and not a fixed time later', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o, { agent: 'codex', state: 'working' })
    Object.assign(run.proc, { ready: false, in_turn: null, first_text: 'build it', opens_turn: true })
    // It animates all the time, so it is never quiet.
    screen.quiet = 0
    screen.show('working', 'loading')
    await eventually(() => o.run(id)!.starting).toBe(true)
    expect(screen.typed).toEqual([])
    screen.show('idle', '› ')
    await eventually(() => screen.typed).toEqual(['build it'])
    expect(o.run(id)).toMatchObject({ starting: false, state: 'working' })
  })

  it('that asks something first needs the user, and takes no message as the answer', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o, { agent: 'codex', state: 'working' })
    Object.assign(run.proc, { ready: false, in_turn: null, first_text: 'build it' })
    screen.show('blocked', 'Do you trust this folder?', '❯ 1. Yes')
    await eventually(() => o.run(id)).toMatchObject({ state: 'waiting', screen_prompt: true, starting: true })
    o.sendToSession(id, 'and test it')
    expect(screen.typed).toEqual([])
    expect(o.chat(id)!.queued).toEqual(['and test it'])
    screen.show('idle', '› ')
    await eventually(() => screen.typed).toEqual(['build it'])
  })
})

describe('listeners', () => {
  it('hear once of all that changed together, and only of the runs that did', async () => {
    const o = await open()
    const [a, b] = [addAgent(o), addAgent(o)]
    await settle()
    const heard: string[] = []
    o.on('run', ({ id }) => heard.push(id))
    a.screen.activity = 'working'
    a.says({ kind: 'turn_started' })
    await eventually(() => stateOf(o, a.id)).toBe('working')
    await settle()
    expect(heard).toEqual([a.id])
    o.rename(b.id, 'B')
    b.run.chat.push({ type: 'status', text: 'x' })
    o.setModel(b.id, 'opus')
    await settle()
    expect(heard).toEqual([a.id, b.id])
  })
})
