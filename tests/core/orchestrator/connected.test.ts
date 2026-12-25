import { folder, home, program } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventually, itemsOf, open, runOf, sessionsOf, stateOf } from './bench'
import { connectedScript } from './connected_agent'
import { AGENTS, configured, heard, resting, says, sent, spec, start, texts } from './connected_bench'
import { AppConfig } from '../../../src/core/config'
import { t } from '../../../src/core/i18n'
import * as inbox from '../../../src/core/inbox'
import { Places, slashItems } from '../../../src/core/session/composer'
import type { Orchestrator } from '../../../src/core/orchestrator'
import { AgentKind } from '../../../src/core/providers'
import { forgetAgent, keepAgent } from '../../../src/core/providers/own_agents'

describe('an agent of the user’s own', () => {
  const started = async (mood: string, prompt: string): Promise<{ o: Orchestrator; id: string }> => {
    keepAgent({ id: 'own:mine', name: 'Mine', command: program(`mine${mood}`, connectedScript(mood)), args: ['acp'], env: [], homepage: '', offer: null })
    const config = configured()
    Object.assign(AppConfig.providerMut(config, 'own:mine'), { command: AgentKind.spec('own:mine').command, extra_args: ['--more'], in_terminal: true })
    const o = await open(folder('ws'), config)
    return { o, id: o.start(spec('own:mine', prompt)) }
  }

  it('is always connected, with the user’s arguments behind its own', async () => {
    const { o, id } = await started('', 'hello there')
    await eventually(() => says(o, id)).toEqual(['heard hello there'])
    expect(heard(o)[0]).toMatchObject({ started: ['acp', '--more'], language: 'acp' })
    expect(o.run(id)).toMatchObject({ connected: true, can: { switch: false } })
  })

  it.each([['broken', 'config.toml is broken'], ['signed_out', 'is not signed in']])('says why it does not start, and is not put into a terminal (%s)', async (mood, why) => {
    const { o, id } = await started(mood, 'hello there')
    await eventually(() => stateOf(o, id)).toBe('failed')
    expect(texts(o, id, 'error').join()).toContain(why)
    expect(heard(o).filter((one) => one.started)).toHaveLength(1)
  })

  it('that was taken off the list is not started: its name could be that of any program', async () => {
    const { o, id } = await started('', 'hello there')
    await resting(o, id)
    forgetAgent('own:mine')
    const next = o.start(spec('own:mine', 'and now?'))
    await eventually(() => stateOf(o, next)).toBe('failed')
    expect(texts(o, next, 'error').join()).toContain('no longer on the list')
  })
})

it('what a connected agent used is counted for the project, turn by turn', async () => {
  const { o, id } = await start('antigravity', 'hello there')
  await resting(o, id)
  o.sendFromChat(id, 'and again', false)
  await eventually(() => says(o, id)).toHaveLength(2)
  await resting(o, id)
  expect((await o.usage(1)).models).toMatchObject([{ agent: 'antigravity', tokens: { input: 200, output: 40, cache_read: 60, cache_write: 0 } }])
})

describe.each(AGENTS)('%s, connected', (agent) => {
  it('gets the message and answers, without a terminal', async () => {
    const { o, id } = await start(agent, 'hello there')
    await eventually(() => says(o, id)).toEqual(['heard hello there'])
    await resting(o, id)
    expect(texts(o, id, 'user_message')).toEqual(['hello there'])
    expect(o.terminal(id)).toBeNull()
    expect(o.run(id)).toMatchObject({ connected: true, starting: false, screen_prompt: false, last_line: 'heard hello there' })
    o.sendFromChat(id, 'and again', false)
    await eventually(() => says(o, id)).toEqual(['heard hello there', 'heard and again'])
    await resting(o, id)
    expect(texts(o, id, 'user_message')).toEqual(['hello there', 'and again'])
    expect(o.conversation(id)).toMatch(/hello there[^]*heard hello there[^]*and again[^]*heard and again/)
  })

  it('gets the user’s words and nothing besides them', async () => {
    const { o, id } = await start(agent, 'Build it.\nThen test it.')
    await eventually(() => says(o, id)).toHaveLength(1)
    expect(texts(o, id, 'user_message')).toEqual(['Build it.\nThen test it.'])
    const got = heard(o).flatMap((one) => one.message?.content ?? one.params?.input?.[0].text ?? one.params?.prompt?.[0].text ?? [])
    expect(got).toEqual(['Build it.\nThen test it.'])
  })

  it.each([[true, 'ran it', 'ok', 'allowed'], [false, 'did not run it', 'error', 'denied']])('asks before it runs something (%s)', async (allow, said, status, state) => {
    const { o, id } = await start(agent, 'run rm x')
    await eventually(() => stateOf(o, id)).toBe('waiting')
    const [item] = inbox.load(o.workspace.store)
    expect(item).toMatchObject({ kind: 'approval', state: 'open', run_id: id })
    o.answerPermission(id, item!.permission!, allow)
    await eventually(() => says(o, id)).toEqual([said])
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'permission_request', detail: 'rm x', state }))
    expect(itemsOf(o, id).filter((one) => one.type === 'tool_call')).toMatchObject([{ input: 'rm x', output: 'output', status }])
    await resting(o, id)
    expect(inbox.load(o.workspace.store)).toMatchObject([{ state: 'answered' }])
  })

  it.runIf(agent === 'claude_code')('has its plan approved by the user', async () => {
    const { o, id } = await start(agent, 'plan')
    await eventually(() => stateOf(o, id)).toBe('waiting')
  })

  it('asks a question with choices, and gets the answer', async () => {
    const { o, id } = await start(agent, 'question')
    await eventually(() => stateOf(o, id)).toBe('waiting')
    const card = itemsOf(o, id).find((item) => item.type === 'ask')
    expect(card).toMatchObject({ text: 'Which one?', options: ['Red', 'Blue'], state: 'pending' })
    o.answer(inbox.load(o.workspace.store)[0]!.id, 'Blue')
    await eventually(() => says(o, id)).toEqual(['you said Blue'])
    await resting(o, id)
  })

  it('stops its turn, and what waits for it waits for the user', async () => {
    const { o, id } = await start(agent, 'wait')
    await eventually(() => runOf(o, id).proc.link?.inTurn).toBe(true)
    o.sendFromChat(id, 'next', false)
    expect(o.chat(id)!.queued).toEqual(['next'])
    await o.interrupt(id)
    await resting(o, id)
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: true })
    expect(says(o, id)).toEqual([])
    o.resumeQueue(id)
    await eventually(() => says(o, id)).toEqual(['heard next'])
  })

  it('stops while it waits for an answer: the question is gone', async () => {
    const { o, id } = await start(agent, 'run rm x')
    await eventually(() => stateOf(o, id)).toBe('waiting')
    await o.interrupt(id)
    await resting(o, id)
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'permission_request', state: 'expired' }))
    expect(inbox.load(o.workspace.store).filter((item) => item.state === 'open')).toEqual([])
  })

  it('says when it is on a usage limit, and when something else went wrong', async () => {
    const { o, id } = await start(agent, 'limit')
    await eventually(() => o.run(id)!.limited).toBe(true)
    const { o: other, id: failing } = await start(agent, 'fail')
    await eventually(() => texts(other, failing, 'error')).toEqual(['The model is overloaded'])
    await resting(other, failing)
  })

  it('that breaks down says why', async () => {
    const { o, id } = await start(agent, 'die')
    await eventually(() => stateOf(o, id)).toBe('failed')
    expect(texts(o, id, 'error').join()).toContain('out of memory')
  })

  it.each(['signed_out', 'broken'])('goes on in its terminal with the same message when it is %s', async (mood) => {
    const { o, id } = await start(agent, 'hello there', mood)
    await eventually(() => o.terminal(id)?.lines().join('') ?? '').toContain('hello there')
    expect(o.run(id)!.connected).toBe(false)
    expect(texts(o, id, 'user_message')).toEqual(['hello there'])
    const why = mood === 'broken' ? 'config.toml is broken' : t('link.sign_in').split('. ')[1]!
    expect(texts(o, id, 'status').join()).toContain(why)
  })

  it('goes on in its terminal and back when the user wants to', async () => {
    const { o, id } = await start(agent, 'hello there')
    await eventually(() => says(o, id)).toHaveLength(1)
    await resting(o, id)
    o.switchWay(id, true)
    await eventually(() => o.terminal(id)?.lines().join('') ?? '').toContain('IN TERMINAL')
    expect(o.run(id)).toMatchObject({ connected: false, session: heardSession(o, id) })
    // Nothing of it is read twice.
    expect(says(o, id)).toEqual(['heard hello there'])
    runOf(o, id).proc.in_turn = false
    await resting(o, id)
    o.switchWay(id, false)
    await eventually(() => o.run(id)!.connected && !o.run(id)!.starting).toBe(true)
    o.sendFromChat(id, 'back again', false)
    await eventually(() => says(o, id)).toEqual(['heard hello there', 'heard back again'])
  })

  it('comes back out of a terminal that stands at a question before it begins', async () => {
    const { o, id } = await start(agent, 'hello there', 'signed_out')
    await eventually(() => o.terminal(id)?.lines().join('') ?? '').toContain('hello there')
    expect(o.run(id)!.starting).toBe(true)
    // Signed in meanwhile.
    program('speakersigned_out', connectedScript())
    o.switchWay(id, false)
    await eventually(() => says(o, id)).toEqual(['heard hello there'])
    expect(texts(o, id, 'user_message')).toEqual(['hello there'])
  })

  it('changes its model while it runs', async () => {
    const { o, id } = await start(agent, 'hello')
    await resting(o, id)
    expect(o.canChangeLive(id).model).toBe(true)
    expect(o.setModel(id, 'small')).toBe('live')
    o.sendFromChat(id, 'more', false)
    await eventually(() => says(o, id)).toHaveLength(2)
    expect(JSON.stringify(heard(o).slice(1))).toContain('"small"')
  })
})

const heardSession = (o: Orchestrator, id: string): string => runOf(o, id).info.session!

describe.each(['claude_code', 'codex'] as const)('%s, in the middle of a turn', (agent) => {
  it('takes a message', async () => {
    const { o, id } = await start(agent, 'wait')
    await eventually(() => runOf(o, id).proc.link?.inTurn).toBe(true)
    await eventually(() => heard(o).length > 2 && o.run(id)!.state === 'working').toBe(true)
    o.sendFromChat(id, 'use tabs', true)
    await eventually(() => says(o, id)).toEqual(['also use tabs'])
    await resting(o, id)
    expect(texts(o, id, 'user_message')).toEqual(['wait', 'use tabs'])
  })
})

describe('Codex, whose terminal asks whether the folder is trusted', () => {
  it('can be left, and the question goes with it', async () => {
    const { o, id } = await start('codex', 'hello there', 'trust')
    await eventually(() => says(o, id)).toHaveLength(1)
    await resting(o, id)
    o.switchWay(id, true)
    await eventually(() => inbox.load(o.workspace.store).filter((item) => item.state === 'open')).toHaveLength(1)
    expect(stateOf(o, id)).toBe('waiting')
    o.switchWay(id, false)
    await eventually(() => o.run(id)!.connected && !o.run(id)!.starting).toBe(true)
    expect(inbox.load(o.workspace.store).filter((item) => item.state === 'open')).toEqual([])
    o.sendFromChat(id, 'back again', false)
    await eventually(() => says(o, id)).toEqual(['heard hello there', 'heard back again'])
  })
})

describe('Claude Code, connected', () => {
  it('goes back to an earlier message, and forks', async () => {
    const { o, id } = await start('claude_code', 'first')
    await eventually(() => says(o, id)).toHaveLength(1)
    await resting(o, id)
    o.sendFromChat(id, 'second', false)
    await eventually(() => says(o, id)).toHaveLength(2)
    await resting(o, id)
    const fork = await o.fork(id, null)
    await eventually(() => runOf(o, fork).proc.link?.isOpen).toBe(true)
    o.sendFromChat(fork, 'aside', false)
    await eventually(() => says(o, fork)).toEqual(['heard first', 'heard second', 'heard aside'])

    const second = o.chat(id)!.entries.find(({ item }) => item.type === 'user_message' && item.text === 'second')!
    expect(await o.rewind(id, second.seq, false)).toBe('second')
    await eventually(() => runOf(o, id).proc.link?.isOpen).toBe(true)
    o.sendFromChat(id, 'another', false)
    await eventually(() => says(o, id)).toEqual(['heard first', 'heard another'])
  })
})

describe('helpers that Claude Code starts by itself', () => {
  const waits = { state: 'waiting_on_agent', waiting_for: ['Look around'] }

  it('are waited for, with what they find, before the session rests; messages go through meanwhile', async () => {
    const { o, id } = await start('claude_code', 'share found')
    const notices: string[] = []
    o.on('notice', ({ kind }) => notices.push(kind))
    await eventually(() => o.run(id)).toMatchObject(waits)
    expect(says(o, id)).toEqual(['shared it'])
    o.sendFromChat(id, 'and you?', false)
    await eventually(() => says(o, id)).toEqual(['shared it', 'heard and you?'])
    await eventually(() => o.run(id)).toMatchObject(waits)
    expect(notices).toEqual([])
    fs.writeFileSync(path.join(o.workspace.root, 'found'), '')
    // The server it left running keeps nobody waiting.
    await resting(o, id)
    expect(says(o, id)).toEqual(['shared it', 'heard and you?', 'heard from its helper'])
    expect(o.run(id)!.waiting_for).toEqual([])
    expect(notices).toEqual(['finished'])
  })

  it('end when the user stops the session, and it goes on after that', async () => {
    const { o, id } = await start('claude_code', 'share never')
    await eventually(() => o.run(id)).toMatchObject(waits)
    await o.interrupt(id)
    await resting(o, id)
    expect(texts(o, id, 'status')).toContain(t('chat.interrupted'))
    expect(runOf(o, id).proc.stop_asked).toBeNull()
    o.sendFromChat(id, 'go on', false)
    await eventually(() => says(o, id)).toEqual(['shared it', 'heard go on'])
    await resting(o, id)
  })

  it('that die unheard are not waited for longer than a moment', async () => {
    const { o, id } = await start('claude_code', 'share dies')
    await eventually(() => o.run(id)).toMatchObject(waits)
    fs.writeFileSync(path.join(o.workspace.root, 'dies'), '')
    const { link } = runOf(o, id).proc
    await eventually(() => link!.goesOn).toBe(true)
    expect(stateOf(o, id)).toBe('waiting_on_agent')
    // As if that moment was over.
    link!.quietFor = () => 5000
    sessionsOf(o).wake(runOf(o, id))
    await resting(o, id)
  })

  it('use the tokens of the session: a limit ends them, too', async () => {
    const o = await open(folder('ws'), Object.assign(configured(), { helper_max_tokens: 1000 }))
    const id = o.start(spec('claude_code', 'hello'))
    await resting(o, id)
    const { id: task } = await o.delegate(id, { task: 'share never', title: 'Cart', to: null, agent: null, model: null, effort: null, worktree: false, after: [] })
    await eventually(() => o.run(task)).toMatchObject({ state: 'waiting_on_agent', waiting_for: expect.arrayContaining(['Look around']) as string[] })
    // Its lead has no answer while they work.
    expect(o.run(id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['Cart'] })
    const usage = { input_tokens: 5000, output_tokens: 0 }
    fs.appendFileSync(runOf(o, task).transcript(path.join(home, '.claude'))!, `${JSON.stringify({ type: 'assistant', uuid: 'u1', requestId: 'r1', message: { id: 'u1', role: 'assistant', model: 'claude-opus-5-6', content: [], usage } })}\n`)
    await eventually(() => sent(o, 'You have used')).toContain('5K of the 1K tokens')
    await eventually(() => o.run(task)).toMatchObject(waits)
    Object.assign((o as unknown as { budgets: object }).budgets, { looked: new WeakMap() })
    await eventually(() => texts(o, id, 'message').join()).toContain('Cosmo ended its turn at its limit of 1K tokens')
    await resting(o, task)
  })
})

describe('what a connected agent offers after a `/`', () => {
  it.each(['claude_code', 'antigravity'] as const)('is what %s says itself', async (agent) => {
    const { o, id } = await start(agent, 'hello')
    await eventually(() => says(o, id)).toHaveLength(1)
    await eventually(() => o.offered(id)?.told?.map(({ insert }) => insert)).toEqual(['/compact', '/tidy'])
    expect(runOf(o, id).isCommand('/tidy')).toBe(true)
    expect(runOf(o, id).isCommand('/etc/hosts is wrong')).toBe(false)
  })

  it('is only what works without a terminal, where it says nothing', async () => {
    const names = (await slashItems('codex', Places.user(folder('cwd')), { told: null })).map(({ name }) => name)
    expect(names).toContain('compact')
    expect(names).not.toContain('approvals')
  })
})

describe('an agent that speaks the ACP', () => {
  it('takes no message in the middle of a turn: it waits for the end', async () => {
    const { o, id } = await start('antigravity', 'until there')
    await eventually(() => runOf(o, id).proc.link?.inTurn).toBe(true)
    expect(o.run(id)!.can.steer).toBe(false)
    o.sendToSession(id, 'after that')
    expect(o.chat(id)!.queued).toEqual(['after that'])
    fs.writeFileSync(path.join(o.workspace.root, 'there'), '')
    await eventually(() => says(o, id)).toEqual(['it is there', 'heard after that'])
  })
})

it('knows for each agent how it is connected', () => {
  const both = AgentKind.all().filter((kind) => AgentKind.spec(kind).connection)
  expect(both).toEqual(expect.arrayContaining(['claude_code', 'codex', 'antigravity', 'opencode']))
  expect(both).not.toContain('ollama')
})
