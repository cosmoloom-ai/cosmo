import { folder } from '../util/sandbox'
import { repo, write } from '../util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAgent, addEnded, eventually, itemsOf, open, runOf, sessionsOf, settings, settle, stateOf, withTranscript } from './bench'
import * as bus from '../../../src/core/bus'
import * as inbox from '../../../src/core/inbox'
import { InboxItem } from '../../../src/core/inbox'
import { RunSpec } from '../../../src/core/orchestrator'

describe('removing a session', () => {
  it('takes its helpers, their files and what is under their names on the bus along', async () => {
    const o = await open()
    const { store } = o.workspace
    const top = addAgent(o, { state: 'working' })
    const helper = addAgent(o, { parent: top.id, state: 'working' })
    const deep = addAgent(o, { parent: helper.id, state: 'working' })
    const other = addAgent(o)
    for (const { id } of [top, helper, deep, other]) {
      sessionsOf(o).log(runOf(o, id), 'line')
      bus.deliver(store, id, bus.Envelope.new_('send', 'x', 'hi'))
      bus.writeDecision(store, id, 'p', true)
      inbox.push(store, { ...InboxItem.new_('error', 'x', 'stuck', ''), run_id: id })
    }
    deep.says({ kind: 'permission_asked', request: 'p1', tool: 'Bash', detail: 'ls', held: true })
    sessionsOf(o).records.flush()
    expect(o.remove(top.id).sort()).toEqual([top.id, helper.id, deep.id].sort())
    expect(o.runs().map((run) => run.id)).toEqual([other.id])
    const names = (): string[] => [...fs.readdirSync(store.runsDir()), ...fs.readdirSync(store.busDir())]
    await eventually(() => names().filter((name) => [top, helper, deep].some(({ id }) => name.startsWith(id)))).toEqual([])
    expect(names().filter((name) => name.startsWith(other.id)).length).toBeGreaterThan(2)
    expect(inbox.load(store).filter((item) => item.state === 'open').map((item) => item.run_id)).toEqual([other.id])
    // Nothing of it is written again.
    await o.shutdown()
    expect(names().some((name) => name.startsWith(deep.id))).toBe(false)
  })

  it('takes along what its agent still writes while it ends', async () => {
    const o = await open()
    const { id, screen } = addAgent(o)
    const hooks = path.join(o.workspace.store.runsDir(), `${id}.hooks.jsonl`)
    let ends = (): void => {}
    screen.kill = () => void (ends = () => screen.exit(false))
    o.remove(id)
    await settle()
    fs.writeFileSync(hooks, 'late')
    ends()
    await eventually(() => fs.existsSync(hooks)).toBe(false)
  })
})

describe('stopping a session', () => {
  it('ends its agent and what it was doing; it stays stopped', async () => {
    const o = await open()
    const { id, screen, writes } = addAgent(o, { state: 'working' })
    withTranscript(runOf(o, id))
    writes({ kind: 'upsert', key: 't1', item: { type: 'tool_call', id: 't1', name: 'Bash', input: 'sleep 9', output: null, status: 'running' } })
    o.stop(id)
    expect(o.run(id)).toMatchObject({ state: 'stopped', resumable: true, starting: false })
    expect(itemsOf(o, id)[0]).not.toMatchObject({ status: 'running' })
    expect(o.wantsReopen(id)).toBe(false)
    await eventually(() => screen.tryWait()).toBe(false)
    expect(stateOf(o, id)).toBe('stopped')
    expect(inbox.load(o.workspace.store)).toEqual([])
    // A message is the user's word to go on.
    o.sendToSession(id, 'go on')
    expect(o.run(id)).toMatchObject({ state: 'queued' })
    o.stop(id)
  })

  it('and starting it again waits for the end of its old process', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o)
    withTranscript(run)
    let ends = (): void => {}
    screen.kill = () => void (ends = () => screen.exit(false))
    o.stop(id)
    o.restart(id)
    await eventually(() => runOf(o, id).command.length).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(run.proc.term).toBeNull()
    ends()
    await eventually(() => run.proc.term).not.toBeNull()
  })
})

describe('an agent that ends', () => {
  it('by itself says so; its last screen is in its log, and nothing of it in the Inbox', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    screen.text = ['built it']
    screen.exit(true)
    await eventually(() => stateOf(o, id)).toBe('done')
    expect(itemsOf(o, id).at(-1)).toEqual({ type: 'status', text: 'The agent ended' })
    expect(inbox.load(o.workspace.store)).toEqual([])
    expect(await o.log(id)).toContain('built it')
  })

  it('with an error says what it said', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    screen.text = ['Invalid API key']
    screen.exit(false)
    await eventually(() => stateOf(o, id)).toBe('failed')
    expect(itemsOf(o, id).at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('Invalid API key') as string })
  })

  it('because the background core died is interrupted, not failed: it can go on', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o, { state: 'working' })
    withTranscript(run)
    screen.gone = true
    screen.exit(false)
    await eventually(() => stateOf(o, id)).toBe('stopped')
    expect(itemsOf(o, id).map((item) => item.type)).toEqual(['status'])
    expect(run.interrupted).toBe(true)
    expect(inbox.load(o.workspace.store)).toEqual([])
    expect(o.reopen(id)).toBe(true)
    o.stop(id)
  })
})

describe('coming back', () => {
  it('without a message starts no turn', async () => {
    const o = await open()
    const run = addEnded(o, 'done')
    expect(o.reopen(run.id)).toBe(true)
    expect(run.next).toEqual({ kind: 'restart', text: '' })
    await eventually(() => stateOf(o, run.id)).toBe('idle')
    expect(itemsOf(o, run.id).map((item) => item.type)).toEqual(['status'])
    expect(() => o.restart(run.id)).toThrow('The agent is running')
    o.stop(run.id)
  })
})

describe('new sessions', () => {
  it('take over a conversation from another agent, or one it keeps on disk', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    await expect(o.handoff(id, 'codex')).rejects.toThrow('nothing to hand off')
    run.chat.push({ type: 'user_message', text: 'Add dark mode' })
    run.chat.push({ type: 'agent_text', text: 'Added a toggle.' })
    run.chat.push({ type: 'agent_text', text: 'Tests pass.' })
    expect(o.turns(id)).toEqual([{ user: true, text: 'Add dark mode' }, { user: false, text: 'Added a toggle.\n\nTests pass.' }])
    const next = runOf(o, await o.handoff(id, 'codex'))
    expect(next.info).toMatchObject({ agent: 'codex' })
    expect(next.spec.prompt).toMatch(/Add dark mode[^]*Tests pass\./)
    // Nothing is left out, so nothing is said of that.
    expect(next.spec.prompt).not.toContain('Left out')
    o.stop(next.id)

    const file = path.join(folder('codex'), 'rollout.jsonl')
    fs.writeFileSync(file, '')
    const resumed = runOf(o, o.startResumed('codex', '27000edd-8c7b-4ac5-a076-8c92e8d63fb7', file, o.workspace.root, 'Old one'))
    expect(resumed).toMatchObject({ source: [file, 0], next: { kind: 'resume', text: '' } })
    expect(() => o.startResumed('codex', '--yolo', file, o.workspace.root, 'x')).toThrow('not a session id')
    o.stop(resumed.id)
  })

  it('that take over know the plan, the changed files, and where the rest of a long conversation is', async () => {
    const root = repo()
    write(root, { 'changed.txt': 'x' })
    const o = await open(root)
    const { id, run } = addAgent(o)
    run.chat.push({ type: 'user_message', text: 'Add dark mode' })
    run.chat.push({ type: 'plan', steps: [{ text: 'Colours', status: 'completed' }, { text: 'Toggle', status: 'in_progress' }] })
    for (let i = 0; i < 40; i++) {
      run.chat.push({ type: 'user_message', text: `question ${i}` })
      run.chat.push({ type: 'agent_text', text: `answer ${i} ${'x'.repeat(1400)}` })
    }
    const next = runOf(o, await o.handoff(id, 'codex'))
    const { prompt } = next.spec
    expect(prompt.length).toBeLessThanOrEqual(12_000)
    expect(prompt).toContain('- [x] Colours\n- [ ] Toggle (in progress)')
    expect(prompt).toContain('Changed files, not committed:\n- changed.txt\n')
    const [, left, whole] = /Left out here: (\d+) earlier messages.*The whole conversation is in (\S+) \(it is long: read only what you need\)/.exec(prompt)!
    const shown = prompt.match(/\n\[(?:User|Agent)\]\n/g)!.length
    expect(Number(left) + shown).toBe(o.turns(id).length)
    expect(fs.readFileSync(whole!, 'utf8')).toContain('question 0')
    o.remove(next.id)
    await eventually(() => fs.existsSync(whole!)).toBe(false)
  })

  it('say why their agent could not be started', async () => {
    const o = await open(undefined, settings(path.join(folder('none'), 'no-such-agent')))
    const id = o.start({ ...RunSpec.default(), title: 'x' })
    await eventually(() => stateOf(o, id)).toBe('failed')
    expect((await o.log(id)).join('\n')).toContain('no-such-agent')
    expect(itemsOf(o, id).at(-1)!.type).toBe('error')
  })

  it('stopped before their agent started never start it', async () => {
    const o = await open()
    const id = o.start({ ...RunSpec.default(), title: 'x' })
    o.stop(id)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(stateOf(o, id)).toBe('stopped')
    expect(runOf(o, id).proc.term).toBeNull()
  })
})
