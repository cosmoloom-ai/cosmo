import { addAgent, eventually, itemsOf, open, runOf, sessionsOf, settle, stateOf } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import * as inbox from '../../../src/core/inbox'
import type { InboxItem } from '../../../src/core/inbox'
import type { Orchestrator } from '../../../src/core/orchestrator'

const asked = (request: string, tool = 'Bash', held = true) => ({ kind: 'permission_asked', request, tool, detail: `${tool} ${request}`, held }) as const
const ran = (request: string) => ({ kind: 'tool_finished', tool: 'Bash', detail: `Bash ${request}` }) as const
const itemsIn = (o: Orchestrator): InboxItem[] => inbox.load(o.workspace.store)
const cards = (o: Orchestrator, id: string): string[] =>
  itemsOf(o, id).flatMap((item) => (item.type === 'permission_request' || item.type === 'ask' ? [item.state] : []))

describe('a permission request', () => {
  it('is a card and an Inbox item; an answer to either settles both', async () => {
    const o = await open()
    const { id, says } = addAgent(o, { state: 'working' })
    says(asked('p1'))
    expect(stateOf(o, id)).toBe('waiting')
    const [item] = itemsIn(o)
    expect(item).toMatchObject({ kind: 'approval', state: 'open', run_id: id, permission: 'p1' })
    o.answer(item!.id, 'Approved. Go ahead.')
    expect(bus.takeDecision(o.workspace.store, id, 'p1')).toBe(true)
    expect(itemsIn(o)[0]).toMatchObject({ state: 'answered', reply: 'Allowed once' })
    expect(() => o.answerPermission(id, 'p1', false)).toThrow('already answered')
    await eventually(() => stateOf(o, id)).toBe('working')
    // Said, but not taken yet.
    expect(cards(o, id)).toEqual(['allowing'])
    says({ kind: 'permission_taken', request: 'p1' })
    expect(cards(o, id)).toEqual(['allowed'])
  })

  it('is denied by words that do not mean yes', async () => {
    const o = await open()
    const { id, says } = addAgent(o, { state: 'working' })
    says(asked('p1'))
    o.answer(itemsIn(o)[0]!.id, 'yesterday you broke it with that')
    expect(bus.takeDecision(o.workspace.store, id, 'p1')).toBe(false)
  })

  it('that another tool’s end does not concern stays open', async () => {
    const o = await open()
    const { id, says } = addAgent(o, { state: 'working' })
    says(asked('p1'), asked('p2'))
    // Two calls of one tool: the first ran after its request was let go, the second is still held.
    says({ kind: 'permission_released', request: 'p1' }, ran('p1'))
    expect(runOf(o, id).proc.requests.map((r) => r.request)).toEqual(['p2'])
    expect(cards(o, id)).toEqual(['answered', 'pending'])
    says(ran('p2'))
    expect(runOf(o, id).proc.requests).toHaveLength(1)
    // Neither is held: the call itself tells them apart.
    says(asked('p3'), { kind: 'permission_released', request: 'p2' }, { kind: 'permission_released', request: 'p3' }, ran('p3'))
    expect(cards(o, id)).toEqual(['answered', 'pending', 'answered'])
  })

  it('goes with the agent, from the Inbox, too; nothing revives a stopped session', async () => {
    const o = await open()
    const { id, says } = addAgent(o, { state: 'working' })
    says(asked('p1'))
    o.stop(id)
    expect(cards(o, id)).toEqual(['expired'])
    expect(itemsIn(o).map((item) => item.state)).toEqual(['archived'])
    says(asked('p2'))
    await settle()
    expect(stateOf(o, id)).toBe('stopped')
    expect(cards(o, id)).toEqual(['expired'])
  })

  describe('that its hook let go', () => {
    /** Asked with a hook that holds it, which gives up after or before the answer. */
    async function released(answer: 'before' | 'after') {
      const o = await open()
      const agent = addAgent(o, { state: 'working' })
      const release = (): void => agent.says({ kind: 'permission_released', request: 'p1' })
      agent.says(asked('p1'))
      if (answer === 'after') release()
      o.answerPermission(agent.id, 'p1', true)
      if (answer === 'before') release()
      return { o, ...agent }
    }

    it.each(['before', 'after'] as const)('gets the answer given %s that at the prompt in the terminal', async (when) => {
      const { o, id, screen } = await released(when)
      // Nobody waits for the file any more: a later request must not find it.
      expect(bus.takeDecision(o.workspace.store, id, 'p1')).toBeNull()
      await settle()
      expect([screen.typed, cards(o, id)]).toEqual([[], ['allowing']])
      screen.show('blocked', 'Do you want to proceed?', '❯ 1. Yes')
      await eventually(() => screen.typed).toEqual(['1'])
      expect(cards(o, id)).toEqual(['allowing'])
      screen.show('working', 'Running…')
      await eventually(() => cards(o, id)).toEqual(['allowed'])
    })

    it('says so when that prompt is gone, too, and types nothing', async () => {
      const { o, id, screen } = await released('before')
      await eventually(() => cards(o, id)).toEqual(['answered'])
      expect(screen.typed).toEqual([])
    })
  })

  it('answered while the prompt of another one is up waits for its own', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    says(asked('p1', 'Bash', false), asked('p2', 'Bash', false))
    screen.show('blocked', 'Run p1?')
    o.answerPermission(id, 'p2', true)
    await settle()
    expect(screen.typed).toEqual([])
    o.answerPermission(id, 'p1', false)
    await eventually(() => screen.typed).toEqual(['\x1b'])
    screen.show('working')
    await eventually(() => cards(o, id)).toEqual(['denied', 'allowing'])
    screen.show('blocked', 'Run p2?')
    await eventually(() => screen.typed).toEqual(['\x1b', '1'])
  })

  it('answered in the terminal is settled once its prompt was there and is gone', async () => {
    const o = await open()
    const { id, run, screen, says } = addAgent(o, { state: 'working' })
    says(asked('p1', 'Bash', false))
    const [request] = run.proc.requests
    // The prompt is not drawn yet: that is no answer, however long it takes.
    screen.show('working')
    await eventually(() => request!.gone_at).not.toBeNull()
    request!.gone_at! -= 10_000
    sessionsOf(o).wake(run)
    await settle()
    screen.show('blocked', 'Run p1?')
    await eventually(() => request!.shown).toBe(true)
    expect(cards(o, id)).toEqual(['pending'])
    screen.show('working')
    await eventually(() => cards(o, id)).toEqual(['answered'])
  })

  it('that only the screen shows gets a card once it stays, and keys as its answer', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { agent: 'copilot', state: 'working' })
    screen.show('blocked', 'Apply this change?', '● 1. Allow once')
    expect(cards(o, id)).toEqual([])
    await eventually(() => cards(o, id)).toEqual(['pending'])
    const { request } = runOf(o, id).proc.requests[0]!
    o.answerPermission(id, request, true)
    await eventually(() => screen.typed).toEqual(['\r'])
    // The prompt is on the screen a moment longer: it is no new one.
    screen.show('blocked')
    await settle()
    expect(cards(o, id)).toEqual(['allowing'])
    screen.show('working', 'Applying…')
    await eventually(() => cards(o, id)).toEqual(['allowed'])
    expect(screen.typed).toHaveLength(1)
  })

  it('that only the screen shows is settled when its prompt goes right after the card came', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { agent: 'copilot', state: 'working' })
    screen.show('blocked', 'Apply this change?')
    o.workspace.events.on('change', ({ domain }) => {
      if (domain === 'inbox') screen.show('working')
    })
    await eventually(() => cards(o, id)).toEqual(['answered'])
  })

  it('can be answered by the session that started the agent, when the user lets it', async () => {
    const o = await open()
    o.setConfig({ ...o['sessions'].config, coordinators_approve: true })
    const lead = addAgent(o, { state: 'working' })
    const helper = addAgent(o, { state: 'working', parent: lead.id })
    helper.says(asked('p1'))
    const [message] = bus.takeMailbox(o.workspace.store, lead.id)
    expect(message!.body).toContain('Bash p1')
  })
})

describe('a question', () => {
  const ask = (o: Orchestrator, id: string, body: string): void => bus.post(o.workspace.store, { ...bus.Envelope.new_('ask', 'lead', body), from_run: id })

  it('waits in the Inbox and as a card; the answer goes to the agent and shows once', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    ask(o, id, 'Tabs or spaces?')
    await eventually(() => stateOf(o, id)).toBe('waiting')
    says({ kind: 'turn_ended' })
    const [item] = itemsIn(o)
    expect(item).toMatchObject({ kind: 'question', title: 'Tabs or spaces?', run_id: id })
    o.answer(item!.id, 'Tabs')
    expect(itemsOf(o, id)).toMatchObject([{ type: 'ask', state: 'answered', reply: 'Tabs' }, { type: 'message', from: 'you', text: 'Tabs' }])
    await eventually(() => screen.typed).toEqual(['<cosmo from="user" kind="reply">\nTabs\n</cosmo>'])
    expect(itemsOf(o, id)).toHaveLength(2)
  })

  it('put away in the Inbox holds its session no longer', async () => {
    const o = await open()
    const { id } = addAgent(o, { state: 'working' })
    ask(o, id, 'Tabs or spaces?')
    await eventually(() => stateOf(o, id)).toBe('waiting')
    inbox.update(o.workspace.store, itemsIn(o)[0]!.id, (item) => void (item.state = 'archived'))
    o.workspace.events.bump('inbox')
    await eventually(() => stateOf(o, id)).toBe('working')
    expect(cards(o, id)).toEqual(['expired'])
  })
})
