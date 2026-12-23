import { write } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { type Agent, addAgent, eventually, itemsOf, open, sessionsOf, settle, stateOf } from './bench'
import * as accounts from '../../../src/core/accounts'
import { Accounts } from '../../../src/core/accounts'
import { now } from '../../../src/core/model'
import type { Orchestrator } from '../../../src/core/orchestrator'
import * as claude from '../../../src/core/session/claude'
import { CONTINUE_MESSAGE } from '../../../src/core/session/limits'

const SESSION = '0b70fa4c-ff1e-4bb6-bbe2-ede92377ef40'
const add = (label: string): string => accounts.update((all) => Accounts.add(all, 'claude', label)).id
const activeOne = (): string | null => Accounts.active(accounts.get(), 'claude')?.id ?? null
const limit = { kind: 'usage_limit', value: { window: 'session', resets_at: now() + 3600 } } as const

/** A session with a conversation in the folder of the account it runs under, read to its end. */
function talking(o: Orchestrator, state: 'idle' | 'working' = 'idle'): Agent {
  const agent = addAgent(o, { state })
  const file = write(claude.transcriptPathIn(accounts.homeFor('claude', null), o.workspace.root, SESSION), '{"type":"summary"}\n')
  agent.run.info.session = SESSION
  agent.run.source = [file, fs.statSync(file).size]
  return agent
}

beforeEach(() => void accounts.update((all) => Object.assign(all, Accounts.default(), { cooldowns: {} })))

describe('another account for a session', () => {
  it('takes its conversation along, at rest only, and resumes it there without a word', async () => {
    const o = await open()
    const work = add('Work')
    const { id, run, screen, says, writes } = talking(o, 'working')
    const [, read] = run.source
    await expect(o.switchAccount(id, work)).rejects.toThrow()
    says({ kind: 'turn_ended' })
    screen.show('idle')
    await eventually(() => stateOf(o, id)).toBe('idle')
    await expect(o.switchAccount(id, 'nobody’s')).rejects.toThrow()

    await o.switchAccount(id, work)
    expect(o.accountId(id)).toBe(work)
    const [file, offset] = run.source
    expect(file!.startsWith(accounts.homeFor('claude', work))).toBe(true)
    expect(offset).toBe(read)
    expect(itemsOf(o, id).at(-1)).toMatchObject({ type: 'status', text: expect.stringContaining('Work') as string })
    // The reader of the old file has nothing to say any more.
    writes({ kind: 'upsert', key: 'late', item: { type: 'agent_text', text: 'late' } })
    says({ kind: 'source_path', value: path.join(path.dirname(file!), 'old.jsonl') })
    expect(run.source).toEqual([file, offset])
    expect(itemsOf(o, id).some((item) => item.type === 'agent_text')).toBe(false)
    await eventually(() => run.command.join(' ')).toContain(`--resume ${SESSION}`)
    expect(run.command.join(' ')).not.toContain(CONTINUE_MESSAGE)
  })

  it('opens a queue that a usage limit holds, and what the old agent still says is not heard', async () => {
    const o = await open()
    const work = add('Work')
    const { id, run, says, writes } = talking(o)
    says({ kind: 'turn_ended' }, limit)
    await eventually(() => o.run(id)!.limit_reset).not.toBeNull()
    o.sendFromChat(id, 'next', false)
    expect(o.chat(id)!.queue_paused).toBe(true)
    const before = run.proc
    await o.switchAccount(id, work)
    expect(o.run(id)).toMatchObject({ limited: false, limit_reset: null })
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: false })
    expect(run.proc).not.toBe(before)
    writes({ kind: 'upsert', key: 'late', item: { type: 'agent_text', text: 'late' } })
    says(limit)
    await settle()
    expect(o.run(id)!.limited).toBe(false)
    o.stop(id)
  })

  it('of a session without a conversation is for its next start', async () => {
    const o = await open()
    const work = add('Work')
    const { id, run, screen } = addAgent(o)
    // It takes its time to end.
    screen.kill = () => {}
    let isFollowed = true
    run.proc.cleanup.push(() => void (isFollowed = false))
    await o.switchAccount(id, work)
    expect([o.accountId(id), stateOf(o, id)]).toEqual([work, 'stopped'])
    // Its old reader would write down where it was in the old account's file.
    expect(isFollowed).toBe(false)
  })
})

describe('a usage limit with other accounts', () => {
  it('moves the session to the next one that has none, and it goes on; new sessions use that too', async () => {
    const o = await open()
    const [first, second] = [add('First'), add('Second')]
    accounts.update((all) => {
      all.auto_switch = true
      Accounts.coolDown(all, 'claude', first, now() + 3600, now())
    })
    const { id, run, says } = talking(o)
    says({ kind: 'turn_ended' }, limit)
    await eventually(() => o.accountId(id)).toBe(second)
    expect(activeOne()).toBe(second)
    expect(Accounts.coolingUntil(accounts.get(), 'claude', null, now())).toBe(limit.value.resets_at)
    await eventually(() => run.command.join(' ')).toContain(CONTINUE_MESSAGE)
    expect(o.run(id)).toMatchObject({ limit_reset: null, limited: false })
    o.stop(id)
    expect(sessionsOf(o).resumable(run)).toBe(true)
  })

  it('waits for the reset when all have one, or the user switches by hand', async () => {
    const o = await open()
    const { id, says } = talking(o)
    accounts.update((all) => (all.auto_switch = true))
    says(limit)
    await eventually(() => o.run(id)!.limit_reset).toBe(limit.value.resets_at)
    const other = talking(o)
    add('Work')
    accounts.update((all) => (all.auto_switch = false))
    other.says(limit)
    await eventually(() => o.run(other.id)!.limit_reset).toBe(limit.value.resets_at)
    expect([o.accountId(id), o.accountId(other.id), activeOne()]).toEqual([null, null, null])
  })
})
