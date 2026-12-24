import { folder, home } from '../util/sandbox'
import { git, repo, write } from '../util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAgent, type Agent, eventually, itemsOf, open, runOf, sessionsOf, settings, settle, stateOf } from './bench'
import { configured, resting, says, sent, spec, start, texts } from './connected_bench'
import { AppConfig } from '../../../src/core/config'
import { setTrusted } from '../../../src/core/config/workspace_trust'
import * as inbox from '../../../src/core/inbox'
import { knowledge } from '../../../src/core/knowledge'
import type { Order, Orchestrator } from '../../../src/core/orchestrator'
import { recordOf, type Run } from '../../../src/core/orchestrator/run'
import { detect } from '../../../src/core/providers'
import { ModelEntry } from '../../../src/core/providers/model_entry'

const order = (task: string, more: Partial<Order> = {}): Order => ({ task, title: null, to: null, agent: null, model: null, effort: null, worktree: false, after: [], ...more })
/** One that works for `parent`, which waits for its answer. */
const helperOf = (o: Orchestrator, parent: Agent, title: string): Agent => addAgent(o, { parent: parent.id, title, owes: true, state: 'working' })
/** It says `text`, and its turn is over. */
function answers({ writes, says }: Agent, text: string): void {
  writes({ kind: 'upsert', key: `a${text.length}`, item: { type: 'agent_text', text } })
  says({ kind: 'turn_ended' })
}
const envelope = ({ id }: Agent, title: string, text: string, failed = ''): string => `<cosmo from="${title}" id="${id}" kind="done"${failed}>\n${text}\n</cosmo>`

describe('work an agent hands over', () => {
  it('goes to a session of the same agent in the same folder, which may do no more', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    Object.assign(lead.run.spec.seat, { model: 'opus', effort: 'high' })
    lead.run.info.permission = 'plan'
    const task = await o.delegate(lead.id, order('Write the tests.\nAll of them.'))
    expect(task).toMatchObject({ title: 'Write the tests.', agent: 'claude_code', model: 'opus', folder: o.workspace.root, branch: null, answer: null })
    expect(o.run(task.id)).toMatchObject({ parent: lead.id, effort: 'high', permission: 'plan' })
    // It gets what it was asked and nothing of Cosmo's.
    expect(runOf(o, task.id).spec.prompt).toBe('Write the tests.\nAll of them.')
    expect(itemsOf(o, lead.id)).toEqual([{ type: 'task', id: task.id, title: 'Write the tests.', agent: 'claude_code' }])
    expect(o.delegated(lead.id).map(({ id }) => id)).toEqual([task.id])
    // Its title is the one it was given, whatever its agent calls the conversation.
    expect(runOf(o, task.id).renamed).toBe(true)
  })

  it('is answered in one message, once nobody works for it any more and its own turn is over', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const [one, two] = [helperOf(o, lead, 'Cart'), helperOf(o, lead, 'Tests')]
    answers(one, 'The cart adds up.')
    await eventually(() => stateOf(o, one.id)).toBe('idle')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => o.run(lead.id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['Cart', 'Tests'] })
    expect(lead.screen.typed).toEqual([])
    answers(two, 'All tests pass.')
    await eventually(() => lead.screen.typed).toEqual([`${envelope(one, 'Cart', 'The cart adds up.')}\n\n${envelope(two, 'Tests', 'All tests pass.')}`])
    expect(itemsOf(o, lead.id)).toEqual([{ type: 'message', from: 'Cart', text: 'The cart adds up.' }, { type: 'message', from: 'Tests', text: 'All tests pass.' }])
    expect(o.run(lead.id)).toMatchObject({ state: 'working', waiting_for: [] })
    // Once is enough.
    lead.says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, lead.id)).toBe('idle')
    o.tick()
    await settle()
    expect(lead.screen.typed).toHaveLength(1)
  })

  it('that is done while the one that asked still works waits until its turn is over', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    answers(helper, 'done')
    await eventually(() => stateOf(o, helper.id)).toBe('idle')
    o.tick()
    await settle()
    expect(lead.screen.typed).toEqual([])
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toEqual([envelope(helper, 'Cart', 'done')])
  })

  it('does not hold up the user: what they write goes to the agent while others work for it', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    helperOf(o, lead, 'Cart')
    o.sendFromChat(lead.id, 'how far are you?', false)
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toEqual(['how far are you?'])
  })

  it('that went wrong says so, with why', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const [fails, ends, stopped] = [helperOf(o, lead, 'Cart'), helperOf(o, lead, 'Tests'), helperOf(o, lead, 'Docs')]
    fails.says({ kind: 'turn_failed', value: 'API Error' })
    ends.screen.text = ['Invalid API key']
    ends.screen.exit(false)
    o.stop(stopped.id)
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toHaveLength(1)
    const [got] = lead.screen.typed
    expect(got).toContain(envelope(fails, 'Cart', 'API Error', ' failed="true"'))
    expect(got).toMatch(/from="Tests"[^>]*failed="true">\n[^<]*Invalid API key/)
    expect(got).toContain(envelope(stopped, 'Docs', 'The user stopped it.', ' failed="true"'))
    // It heard of it: the user is not told as well.
    expect(inbox.load(o.workspace.store)).toEqual([])
  })

  it('has its long answer cut; all of it is there to read', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    const long = 'x'.repeat(20_000)
    answers(helper, long)
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toHaveLength(1)
    expect(lead.screen.typed[0]!.length).toBeLessThan(12_300)
    expect(lead.screen.typed[0]).toContain('task_read has all of it')
    expect(o.readDelegated(lead.id, helper.id)).toMatchObject({ state: 'idle', answer: long })
  })

  it('that was read already is not told again', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const [read, other] = [helperOf(o, lead, 'Cart'), helperOf(o, lead, 'Tests')]
    expect(o.readDelegated(lead.id, read.id).answer).toBeNull()
    answers(read, 'It adds up.')
    await eventually(() => stateOf(o, read.id)).toBe('idle')
    expect(o.readDelegated(lead.id, read.id).answer).toBe('It adds up.')
    answers(other, 'They pass.')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toEqual([envelope(other, 'Tests', 'They pass.')])
  })

  it('can be talked about: the agent goes on with it, and answers again', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    o.tellDelegated(lead.id, helper.id, 'in euros')
    // Into the turn it is in.
    expect(helper.screen.typed).toEqual(['in euros'])
    answers(helper, 'In euros now.')
    await eventually(() => stateOf(o, helper.id)).toBe('idle')
    o.readDelegated(lead.id, helper.id)
    o.tellDelegated(lead.id, helper.id, 'and in lira')
    expect(helper.screen.typed).toEqual(['in euros', 'and in lira'])
    lead.says({ kind: 'turn_ended' })
    await eventually(() => o.run(lead.id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['Cart'] })
    answers(helper, 'In both.')
    await eventually(() => lead.screen.typed).toEqual([envelope(helper, 'Cart', 'In both.')])
  })

  it('that the user interrupts holds nobody up; what comes of it later is still told', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, lead.id)).toBe('waiting_on_agent')
    await o.interrupt(helper.id)
    helper.says({ kind: 'interrupted' })
    helper.screen.show('idle')
    await eventually(() => [lead, helper].map(({ id }) => stateOf(o, id))).toEqual(['idle', 'idle'])
    expect(lead.screen.typed).toEqual([])
    o.sendToSession(helper.id, 'only the totals')
    await eventually(() => stateOf(o, lead.id)).toBe('waiting_on_agent')
    answers(helper, 'Only those.')
    await eventually(() => lead.screen.typed).toEqual([envelope(helper, 'Cart', 'Only those.')])
  })

  it('is no news to the user when it is done, but its questions are', async () => {
    const o = await open()
    const notices: unknown[] = []
    o.on('notice', (notice) => notices.push(notice))
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    answers(helper, 'done')
    await eventually(() => stateOf(o, helper.id)).toBe('idle')
    await settle()
    expect(notices).toEqual([])
    expect(o.run(helper.id)!.unseen).toBe(false)
    const asks = helperOf(o, lead, 'Tests')
    await settle()
    asks.says({ kind: 'permission_asked', request: 'p1', tool: 'Bash', detail: 'rm x', held: true })
    await eventually(() => notices).toMatchObject([{ run_id: asks.id, kind: 'needs_you' }])
    // Until it is answered the work is not done.
    lead.says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, lead.id)).toBe('waiting_on_agent')
  })

  it('runs six at a time; the next one starts when one rests', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helpers = Array.from({ length: 6 }, (_, i) => helperOf(o, lead, `Part ${i}`))
    const { id } = await o.delegate(lead.id, order('Part 6'))
    expect(runOf(o, id).proc.launched).toBe(false)
    // Another session's are counted apart, and the user's own never wait.
    const other = addAgent(o, { state: 'working' })
    expect(runOf(o, (await o.delegate(other.id, order('Mine'))).id).proc.launched).toBe(true)
    answers(helpers[0]!, 'done')
    await eventually(() => runOf(o, id).proc.launched).toBe(true)
  })
})

describe('the parts of a divided task, when all are done', () => {
  /** A project whose tests an agent ran before: `test` is what one of them holds. */
  async function project(test: string, trusted = true): Promise<Orchestrator> {
    const o = await open()
    const { root } = o.workspace
    write(root, { 'tests/a.test.mjs': `import test from 'node:test'\nimport assert from 'node:assert'\nimport fs from 'node:fs'\n${test}\n` })
    setTrusted(root, trusted)
    await knowledge.checked(root, root, [{ command: 'node --test tests/*.test.mjs', whole: true, ok: true, counts: '', failures: '', at: Date.now() }], { files: [], commit: null, branch: null, session: null })
    return o
  }
  const changes = (o: Orchestrator, { writes }: Agent, file: string): void => writes({ kind: 'upsert', key: file, item: { type: 'diff', file: path.join(o.workspace.root, file), hunks: [] } })
  const longer = { timeout: 4000 }

  it('are tested together by Cosmo; the lead gets only what fails, with the answers', async () => {
    const o = await project("test('is well', () => new Promise((done) => setTimeout(done, 300)))\ntest('adds up', () => assert.equal(3, 4, 'three is not four'))")
    const lead = addAgent(o, { state: 'working' })
    const [one, two] = [helperOf(o, lead, 'Cart'), helperOf(o, lead, 'Docs')]
    changes(o, one, 'src/cart.ts')
    answers(one, 'The cart adds up.')
    lead.says({ kind: 'turn_ended' })
    await settle()
    expect(lead.screen.typed).toEqual([])
    answers(two, 'Written.')
    await expect.poll(() => o.run(lead.id)!.waiting_for, longer).toEqual(['node --test tests/*.test.mjs'])
    await expect.poll(() => lead.screen.typed.length, longer).toBe(1)
    const [told] = lead.screen.typed
    expect(told).toMatch(/^<cosmo from="Cosmo" kind="done">\nChecked with all parts in place:\n`node --test tests\/\*\.test\.mjs` failed \(1 passed, 1 failed, [\d.]+ s\):\n/)
    expect(told).toContain('three is not four')
    expect(told).not.toContain('is well')
    expect(told).toContain('The cart adds up.\n\nFiles it changed: src/cart.ts')
    expect(told).toContain('Written.')
    expect(itemsOf(o, lead.id).map((item) => item.type === 'message' && item.from).sort()).toEqual(['Cart', 'Cosmo', 'Docs'])
    const { root } = o.workspace
    await expect.poll(() => knowledge.checks(root, root), longer).toMatchObject([{ ok: false, counts: '1 passed, 1 failed' }])
  })

  it('are tested again when one of them went on meanwhile', async () => {
    const o = await project("test('waits', () => new Promise((done) => { fs.appendFileSync('began', 'x'); setTimeout(done, 700) }))")
    const began = (): string => fs.readFileSync(path.join(o.workspace.root, 'began'), { encoding: 'utf8', flag: 'a+' })
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    changes(o, helper, 'src/cart.ts')
    answers(helper, 'It adds up.')
    lead.says({ kind: 'turn_ended' })
    await expect.poll(began, longer).toBe('x')
    helper.says({ kind: 'turn_started' })
    await settle()
    expect(lead.screen.typed).toEqual([])
    changes(o, helper, 'src/price.ts')
    helper.says({ kind: 'turn_ended' })
    await expect.poll(() => lead.screen.typed.length, longer).toBe(1)
    expect(began()).toBe('xx')
    expect(lead.screen.typed[0]).toMatch(/passed \(1 passed, [\d.]+ s\)\n<\/cosmo>/)
  })

  it.each([
    ['the workspace is not trusted', false, () => {}],
    ['the user turned it off', true, (o: Orchestrator) => void (sessionsOf(o).config.run_checks = false)],
    ['the lead only plans', true, (__: Orchestrator, lead: Agent) => void (lead.run.info.permission = 'plan')],
    ['no file was changed', true, (_: Orchestrator, __: Agent, helper: Agent) => helper.run.chat.truncate(0)],
    ['a part was not done', true, (o: Orchestrator, lead: Agent) => o.stop(helperOf(o, lead, 'Stopped').id)]
  ])('are not tested when %s', async (_, trusted, prepare) => {
    const o = await project("test('leaves a trace', () => fs.writeFileSync('began', ''))", trusted)
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    changes(o, helper, 'src/cart.ts')
    prepare(o, lead, helper)
    answers(helper, 'It adds up.')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toHaveLength(1)
    expect(lead.screen.typed[0]).not.toContain('Checked')
    expect(fs.existsSync(path.join(o.workspace.root, 'began'))).toBe(false)
  })
})

describe('the one that hands work over', () => {
  it('cannot be one that was handed its own work', async () => {
    const o = await open()
    const helper = helperOf(o, addAgent(o, { state: 'working' }), 'Cart')
    await expect(o.delegate(helper.id, order('You do it'))).rejects.toThrow('do it yourself')
  })

  it('reaches only its own tasks', async () => {
    const o = await open()
    const [lead, other] = [addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' })]
    const helper = helperOf(o, lead, 'Cart')
    for (const act of [() => o.readDelegated(other.id, helper.id), () => o.tellDelegated(other.id, helper.id, 'x'), () => o.stopDelegated(other.id, helper.id)]) expect(act).toThrow('There is none')
    expect(() => o.readDelegated(lead.id, 'nope')).toThrow(`There is ${helper.id} (Cart).`)
    o.stopDelegated(lead.id, helper.id)
    expect(stateOf(o, helper.id)).toBe('stopped')
  })

  it('takes them along when it is stopped, and hears nothing of them', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    o.stop(lead.id)
    expect([lead, helper].map(({ id }) => stateOf(o, id))).toEqual(['stopped', 'stopped'])
    o.tick()
    await settle()
    expect(itemsOf(o, lead.id).filter((item) => item.type === 'message')).toEqual([])
  })

  it('ends their turns with its own; nothing of them starts it again', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, lead.id)).toBe('waiting_on_agent')
    await o.interrupt(lead.id)
    expect(helper.screen.typed).toEqual(['\x1b'])
    helper.says({ kind: 'turn_ended' })
    await eventually(() => [lead, helper].map(({ id }) => stateOf(o, id))).toEqual(['idle', 'idle'])
    o.tick()
    await settle()
    expect(lead.screen.typed).toEqual([])
  })

  it('still waits for them after Cosmo was closed', async () => {
    const root = folder('ws')
    const o = await open(root)
    const lead = addAgent(o, { state: 'working' })
    const helper = helperOf(o, lead, 'Cart')
    for (const { id } of [lead, helper]) sessionsOf(o).touch(runOf(o, id))
    await o.shutdown()
    const next = await open(root)
    expect([lead, helper].map(({ id }) => runOf(next, id).owes)).toEqual([false, true])
  })
})

describe('what the order names', () => {
  const models = [ModelEntry.new_('gpt-6-large', 'GPT-6 Large'), ModelEntry.new_('gpt-6-mini', 'GPT-6 Mini')]
  const asked = async (more: Partial<Order>): Promise<unknown> => {
    const config = settings()
    AppConfig.providerMut(config, 'codex').listed = { models } as never
    AppConfig.providerMut(config, 'aider').disabled = true
    const o = await open(undefined, config)
    const lead = addAgent(o, { state: 'working' })
    Object.assign(lead.run.spec.seat, { model: 'opus', effort: 'high' })
    const { id } = await o.delegate(lead.id, order('Do it', more))
    return runOf(o, id).spec.seat
  }

  it('is an agent, a model and an effort, by the names people use', async () => {
    expect(await asked({ agent: 'codex', model: 'mini', effort: 'low' })).toMatchObject({ agent: 'codex', model: 'gpt-6-mini', effort: 'low' })
    // The model and effort of another agent say nothing here.
    expect(await asked({ agent: 'Codex' })).toMatchObject({ agent: 'codex', model: 'default', effort: 'default' })
    expect(await asked({ agent: 'claude' })).toMatchObject({ agent: 'claude_code', model: 'opus', effort: 'high' })
  })

  it('or is refused with what there is, so that the agent can ask again', async () => {
    await expect(asked({ agent: 'nobody' })).rejects.toThrow('No agent `nobody` here')
    await expect(asked({ agent: 'aider' })).rejects.toThrow('No agent `aider` here')
    await expect(asked({ agent: 'codex', model: 'gpt-6' })).rejects.toThrow('has no model `gpt-6`. It has gpt-6-large, gpt-6-mini.')
    await expect(asked({ agent: 'codex', effort: 'enormous' })).rejects.toThrow('No effort `enormous`')
    await expect(asked({ task: '  ' })).rejects.toThrow('`task` is empty')
  })
})

describe('work in a worktree of its own', () => {
  it('starts from the last commit where the one that asks works, and its answer says where it is', async () => {
    const root = repo()
    const o = await open(root)
    const lead = addAgent(o, { state: 'working' })
    // It works in a worktree itself.
    const own = path.join(folder('trees'), 'own')
    git(root, 'worktree', 'add', '-q', '-b', 'feature', own)
    git(own, 'commit', '-q', '--allow-empty', '-m', 'half way')
    lead.run.info.cwd = own
    const { id } = await o.delegate(lead.id, order('Cart totals', { worktree: true }))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\/cart-totals/)
    const { cwd, branch } = o.run(id)!
    expect([root, own]).not.toContain(cwd)
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('half way')
    expect(runOf(o, id).spec.prompt).toMatch(/^Cart totals\n\nYou work in a git worktree/)
    o.stop(id)
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toHaveLength(1)
    expect(lead.screen.typed[0]).toContain(`Its work is in the branch ${branch}, in ${cwd}`)
  })

  it('needs a commit to start from', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    await expect(o.delegate(lead.id, order('Cart', { worktree: true }))).rejects.toThrow('needs a commit')
    expect(o.delegated(lead.id)).toEqual([])
    expect(fs.readdirSync(o.workspace.root)).not.toContain('worktrees')
  })
})

describe('work that stops on a usage limit', () => {
  /** A lead, and work it handed to Codex, which is on its limit now. */
  async function limited(config = configured()): Promise<{ o: Orchestrator; id: string; task: string }> {
    await detect.refresh(config)
    const o = await open(repo(), config)
    const id = o.start(spec('claude_code', 'hello'))
    await resting(o, id)
    const { id: task } = await o.delegate(id, order('limit the cart to ten things', { title: 'Cart', agent: 'codex' }))
    await eventually(() => o.run(task)?.limited).toBe(true)
    // Its rest counts from here.
    await eventually(() => stateOf(o, task)).toBe('idle')
    return { o, id, task }
  }
  /** Long enough on it that no other account goes on. */
  const later = (o: Orchestrator, task: string): void => {
    runOf(o, task).proc.state_since -= 10_000
    o.tick()
  }
  const others = (o: Orchestrator, ...known: string[]) => o.runs().filter((run) => !known.includes(run.id))

  it('goes on with another agent in the same folder, which answers in its place', async () => {
    const { o, id, task } = await limited()
    o.sendToSession(task, 'and in euros')
    later(o, task)
    await expect.poll(() => others(o, id, task), { timeout: 5000 }).toMatchObject([{ title: 'Cart', agent: 'claude_code', parent: id }])
    const [next] = others(o, id, task)
    expect(texts(o, task, 'status').at(-1)).toBe('Claude Code goes on with this work: the usage limit is reached.')
    // It does not go on as well when its limit resets.
    expect(o.run(task)!.limit_reset).toBeNull()
    expect(runOf(o, task).owes).toBe(false)
    await expect.poll(() => sent(o, 'limit the cart to ten things\n'), { timeout: 5000 }).toMatch(/<work_so_far>\nCodex began this and stopped on its usage limit\. .*\nIt changed no files yet\.\nAll it said, if you need it: \S+\.carry\.md\n<\/work_so_far>/)
    // The lead knows it by the id it was given.
    expect(o.readDelegated(id, task).id).toBe(next!.id)
    expect(itemsOf(o, id)).toContainEqual({ type: 'task', id: next!.id, title: 'Cart', agent: 'claude_code' })
    // The stand-in of the other agent is on its limit as well, and so there is nobody left but the third.
    await expect.poll(() => o.run(next!.id)!.limited, { timeout: 5000 }).toBe(true)
    // Once its limit is over it goes on with what waited; the lead hears who began the work and who finished it.
    runOf(o, next!.id).limit = null
    runOf(o, next!.id).info.limit_reset = null
    o.sendToSession(next!.id, 'and test it')
    await expect.poll(() => texts(o, id, 'message').join('\n'), { timeout: 5000 }).toContain(`Codex began this (task ${task}) and stopped on its usage limit; Cosmo had Claude Code finish it (task ${next!.id}).\n\nheard and in euros`)
  })

  it.each([
    ['the user turned that off', (config: AppConfig) => void (config.pass_on_after_limit = false), () => {}],
    ['it resets soon', () => {}, (run: Run) => void (run.limit = { resets_at: Math.floor(Date.now() / 1000) + 300 })],
    ['there is no other agent', (config: AppConfig) => AppConfig.providerMut(config, 'claude_code') && (config.providers = config.providers.map((one) => (one.kind === 'codex' ? one : { ...one, disabled: one.kind !== 'claude_code' }))), () => {}]
  ])('waits when %s', async (_, set, change) => {
    const config = configured()
    const { o, id, task } = await limited(config)
    set(config)
    if (_ === 'there is no other agent') runOf(o, id).limit = { resets_at: null }
    change(runOf(o, task))
    later(o, task)
    await settle()
    await settle()
    expect(others(o, id, task)).toEqual([])
    expect(runOf(o, task).owes).toBe(true)
  })
})

describe('work with a limit of tokens', () => {
  /** A lead, and work that goes on until it is told otherwise. */
  async function limited(max_tokens: number, work = 'until never'): Promise<{ o: Orchestrator; id: string; task: string; uses(tokens: number): Promise<void> }> {
    const o = await open(folder('ws'), Object.assign(configured(), { helper_max_tokens: max_tokens }))
    const id = o.start(spec('claude_code', 'hello'))
    await resting(o, id)
    const { id: task } = await o.delegate(id, order(work, { title: 'Cart' }))
    await eventually(() => stateOf(o, task)).toBe('working')
    await expect.poll(() => recordOf(runOf(o, task), path.join(home, '.claude')), { timeout: 3000 }).not.toBeNull()
    const record = (await recordOf(runOf(o, task), path.join(home, '.claude')))!
    let requests = 0
    /** Its record says so, and Cosmo looks at it. */
    const uses = async (tokens: number): Promise<void> => {
      const message = { id: `u${++requests}`, role: 'assistant', model: 'claude-opus-5-6', content: [], usage: { input_tokens: tokens, output_tokens: 0 } }
      fs.appendFileSync(record, `${JSON.stringify({ type: 'assistant', uuid: `u${requests}`, requestId: `r${requests}`, timestamp: new Date().toISOString(), message })}\n`)
      // As if the last look at it was long ago.
      Object.assign((o as unknown as { budgets: object }).budgets, { looked: new WeakMap() })
      o.tick()
    }
    return { o, id, task, uses }
  }

  it('is told to come to an end near it, and ended there: the lead gets what there is', async () => {
    const { o, id, task, uses } = await limited(1_000_000, 'talk')
    expect(runOf(o, task).spec.max_tokens).toBe(1_000_000)
    await uses(850_000)
    await expect.poll(() => sent(o, 'You have used'), { timeout: 3000 }).toMatch(/^You have used 850K of the 1M tokens there are for this part\./)
    expect(stateOf(o, task)).toBe('working')
    await uses(200_000)
    // It goes on using tools.
    await expect.poll(async () => (await uses(0), stateOf(o, task)), { timeout: 5000 }).toBe('idle')
    expect(texts(o, task, 'status')).toContain('Stopped at its limit of 1M tokens.')
    await eventually(() => texts(o, id, 'message').join()).toContain('Cosmo ended its turn at its limit of 1M tokens: it is not finished.')
    // More work gets as many again.
    o.tellDelegated(id, task, 'until never')
    await eventually(() => stateOf(o, task)).toBe('working')
    await uses(500_000)
    await settle()
    expect(stateOf(o, task)).toBe('working')
    expect(runOf(o, task)).toMatchObject({ counted_from: 1_050_000, stopped_at: null })
  })

  it('may end its answer over it, and has as many again for what it is asked next', async () => {
    const { o, id, task, uses } = await limited(1_000_000)
    // One request took it from below the mark to above the limit: it is told first.
    await uses(1_200_000)
    await expect.poll(() => sent(o, 'You have used'), { timeout: 3000 }).toMatch(/^You have used 1\.2M of the 1M tokens/)
    await uses(100_000)
    await settle()
    expect(stateOf(o, task)).toBe('working')
    fs.writeFileSync(path.join(o.run(id)!.cwd, 'never'), '')
    await eventually(() => texts(o, id, 'message').join()).toContain('it is there')
    expect(texts(o, id, 'message').join()).not.toContain('not finished')
    o.tick()
    expect(runOf(o, task)).toMatchObject({ counted_from: 1_300_000, stopped_at: null })
  })
})

describe('agents Cosmo is connected to', () => {
  it('hand work to one of another kind, and go on with its answer', async () => {
    const { o, id } = await start('claude_code', 'hello')
    await resting(o, id)
    const task = await o.delegate(id, order('add it up', { agent: 'codex' }))
    await eventually(() => says(o, task.id)).toEqual(['heard add it up'])
    await eventually(() => says(o, id)).toHaveLength(2)
    expect(says(o, id)[1]).toMatch(/^heard <cosmo from="add it up"/)
    expect(texts(o, id, 'message')).toEqual(['heard add it up'])
    await resting(o, id)
  })

  it('have a question of the other in between: it is the user’s to answer', async () => {
    const o = await open(folder('ws'), configured())
    const id = o.start(spec('codex', 'hello'))
    await resting(o, id)
    const task = await o.delegate(id, order('run rm x', { agent: 'claude' }))
    await eventually(() => stateOf(o, task.id)).toBe('waiting')
    expect(stateOf(o, id)).toBe('waiting_on_agent')
    o.answerPermission(task.id, inbox.load(o.workspace.store)[0]!.permission!, true)
    await eventually(() => texts(o, id, 'message')).toEqual(['ran it'])
    await resting(o, id)
  })
})
