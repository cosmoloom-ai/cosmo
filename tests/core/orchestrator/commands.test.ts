import { addAgent, addEnded, eventually, open, sessionsOf, settle, stateOf, withTranscript, type Agent } from './bench'
import { write } from '../util/repo'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Orchestrator } from '../../../src/core/orchestrator'
import { batchSize, isCommand } from '../../../src/core/orchestrator/commands'

const none = new Set<string>()

/** The agent took the last message, and is at rest again. */
async function rests(o: Orchestrator, { id, run, screen, says }: Agent): Promise<void> {
  says({ kind: 'turn_started' })
  says({ kind: 'turn_ended' })
  screen.show('idle')
  await eventually(() => stateOf(o, id)).toBe('idle')
  run.proc.state_since -= 10_000
  sessionsOf(o).wake(run)
  await settle()
  await settle()
}

describe('a command', () => {
  it('is a word after a slash that the agent has, or that no file has for its path', () => {
    expect(['/compact', ' /plugin:review the tests', '/doctor', '/review\nall of it'].map((text) => isCommand(text, none))).toEqual([true, true, true, true])
    expect(['/', '//x', '/etc/hosts is wrong', 'see /compact', '1/2'].some((text) => isCommand(text, none))).toBe(false)
    // A folder that is there: on Windows of the drive the test runs on.
    const folder = fs.readdirSync('/').find((name) => /^[a-z]+$/i.test(name))!
    expect(isCommand(`/${folder} is full`, none)).toBe(false)
    expect(isCommand(`/${folder} is full`, new Set([folder]))).toBe(true)
  })

  it('is a batch of its own', () => {
    const size = (...texts: string[]): number => batchSize(texts, (text) => text.startsWith('/'))
    expect([size(), size('a', 'b'), size('a', 'b', '/c', 'd'), size('/c', 'd'), size('/c')]).toEqual([0, 2, 2, 1, 1])
  })

  it('goes alone and in its place; the texts around it are joined', async () => {
    const o = await open()
    const agent = addAgent(o, { state: 'working' })
    const { id, screen } = agent
    for (const text of ['one', 'two', '/compact', 'three']) o.sendFromChat(id, text, false)
    await rests(o, agent)
    expect(screen.typed).toEqual(['one\n\ntwo'])
    await rests(o, agent)
    expect(screen.typed).toEqual(['one\n\ntwo', '/compact'])
    // No hook tells what it does: while the screen shows it at work, nothing follows.
    screen.show('working', '✻ Compacting…')
    await eventually(() => agent.run.proc.sent_at).toBeNull()
    expect(stateOf(o, id)).toBe('working')
    expect(screen.typed).toHaveLength(2)
    screen.show('idle')
    await eventually(() => screen.typed).toEqual(['one\n\ntwo', '/compact', 'three'])
  })

  it('never goes into a running turn', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    o.sendFromChat(id, '/compact', true)
    o.sendToSession(id, '/clear')
    expect(o.chat(id)!.queued).toEqual(['/compact', '/clear'])
    expect(() => o.steerQueued(id, o.chat(id)!.queued_ids[0]!)).toThrow('when the turn is over')
    expect(o.chat(id)!.queued).toHaveLength(2)
    expect(screen.typed).toEqual([])
  })

  it('stays apart when the whole queue is sent', async () => {
    const o = await open()
    const { id } = addAgent(o, { state: 'working' })
    for (const text of ['one', 'two', '/compact', 'three', 'four']) o.sendFromChat(id, text, false)
    o.sendAllQueued(id)
    expect(o.chat(id)!.queued).toEqual(['one\n\ntwo', '/compact', 'three\n\nfour'])
  })

  it('wakes an ended session alone; it is typed and no argument of the start', async () => {
    const o = await open()
    write(o.workspace.root, { '.claude/commands/ship.md': 'Ship it.' })
    const run = addEnded(o, 'done')
    withTranscript(run)
    o.sendToSession(run.id, '/ship')
    o.sendFromChat(run.id, 'then rest', false)
    await eventually(() => run.command.length).toBeGreaterThan(0)
    expect(run.command.join(' ')).not.toContain('/ship')
    expect(o.chat(run.id)!.queued).toEqual(['then rest'])
    await eventually(() => run.commands.has('ship')).toBe(true)
    o.stop(run.id)
  })
})
