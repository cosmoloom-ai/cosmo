import { folder } from '../util/sandbox'
import { git, repo, write } from '../util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAgent, addEnded, eventually, itemsOf, open, runOf, stateOf, type Seat } from './bench'
import * as checkpoints from '../../../src/core/checkpoints'
import { forkEnd } from '../../../src/core/orchestrator/branching'
import { carryFile } from '../../../src/core/orchestrator/records'
import type { Run } from '../../../src/core/orchestrator/run'
import { turnsOf } from '../../../src/core/orchestrator/turns'
import { type Orchestrator, RunSpec } from '../../../src/core/orchestrator'
import { Chat, type ChatEntry, type ChatItem } from '../../../src/core/session'
import { recordUuid } from '../../../src/core/session/fork'

const record = (uuid: string, parentUuid: string | null, text: string): object =>
  uuid.startsWith('u')
    ? { type: 'user', uuid, parentUuid, sessionId: 's0', message: { role: 'user', content: text } }
    : { type: 'assistant', uuid, parentUuid, sessionId: 's0', message: { content: [{ type: 'text', text }] } }
const RECORDS = [record('u1', null, 'fix the bug'), record('a1', 'u1', 'fixed it'), record('u2', 'a1', 'now add a test'), record('a2', 'u2', 'added')]

/** An ended Claude session whose chat came from its transcript. */
function claudeSession(o: Orchestrator, more: Seat = {}): Run {
  const chat = new Chat()
  chat.apply([
    { kind: 'user_seen', key: 'c:u1:0:t', text: 'fix the bug' },
    { kind: 'upsert', key: 'c:a1:0:t', item: { type: 'agent_text', text: 'fixed it' } },
    { kind: 'user_seen', key: 'c:u2:0:t', text: 'now add a test' },
    { kind: 'upsert', key: 'c:a2:0:t', item: { type: 'agent_text', text: 'added' } }
  ])
  const run = addEnded(o, 'stopped', { title: 'Bug', chat, ...more })
  const file = path.join(folder('claude'), 's0.jsonl')
  fs.writeFileSync(file, RECORDS.map((r) => `${JSON.stringify(r)}\n`).join(''))
  run.info.session = 's0'
  run.source = [file, fs.statSync(file).size]
  return run
}

const linesOf = (file: string): string[] => fs.readFileSync(file, 'utf8').trim().split('\n')
const recordsIn = (file: string): Record<string, unknown>[] => linesOf(file).map((line) => JSON.parse(line) as Record<string, unknown>)
const seqOf = (o: Orchestrator, id: string, text: string): number =>
  o.chat(id)!.entries.find(({ item }) => item.type === 'user_message' && item.text === text)!.seq

describe('a fork', () => {
  it('ends after the turn it is made from; a running one is left out', () => {
    const items: ChatItem[] = [
      { type: 'user_message', text: 'a' },
      { type: 'agent_text', text: 'one' },
      { type: 'agent_text', text: 'two' },
      { type: 'user_message', text: 'b' },
      { type: 'agent_text', text: 'three' }
    ]
    // Entries keep their numbers when the oldest are dropped from a long chat.
    const entries = items.map((item, i): ChatEntry => ({ seq: 10 + i, ts: 0, key: null, item }))
    expect([forkEnd(entries, 11, false), forkEnd(entries, 14, false), forkEnd(entries, null, false), forkEnd(entries, null, true)]).toEqual([3, 5, 5, 3])
    expect(turnsOf(entries.slice(0, 3))).toEqual([{ user: true, text: 'a' }, { user: false, text: 'one\n\ntwo' }])
  })

  it('of Claude resumes a copy of its transcript, cut there', async () => {
    const o = await open()
    const { id, source } = claudeSession(o)
    const seq = o.chat(id)!.entries[1]!.seq
    const fork = runOf(o, await o.fork(id, seq))
    const { session } = fork.info
    expect(fork.info).toMatchObject({ title: 'Fork: Bug', cwd: o.workspace.root })
    expect(fork.next).toEqual({ kind: 'resume', session, text: '' })
    const [file, offset] = fork.source as [string, number]
    expect(path.dirname(file)).toBe(path.dirname(source[0]!))
    const copied = recordsIn(file)
    expect(copied).toHaveLength(2)
    expect(copied.every((r) => r.sessionId === session)).toBe(true)
    // What was copied is not read into the chat again.
    expect(offset).toBe(fs.statSync(file).size)
    expect(itemsOf(o, fork.id)).toMatchObject([{ text: 'fix the bug' }, { text: 'fixed it' }, { type: 'status' }])
    const uuids = copied.map((r) => r.uuid)
    expect(fork.chat.entries().slice(0, 2).map((e) => uuids.includes(recordUuid(e.key!)))).toEqual([true, true])
    expect(itemsOf(o, id)).toHaveLength(4)
    o.stop(fork.id)
  })

  it('beside the chat asks its question at once, while the session works on', async () => {
    const o = await open()
    const { id } = claudeSession(o)
    const side = runOf(o, await o.sideChat(id, ' why? '))
    expect(side.info.title).toBe('Side chat: Bug')
    expect(side.next).toMatchObject({ kind: 'resume', text: 'why?' })
    expect(itemsOf(o, side.id).at(-1)).toEqual({ type: 'user_message', text: 'why?' })
    o.stop(side.id)
  })

  it('of an agent that cannot fork carries the conversation in a file that goes with it', async () => {
    const o = await open()
    const { id } = claudeSession(o, { agent: 'codex' })
    const fork = runOf(o, await o.fork(id))
    const file = carryFile(o.workspace.store, fork.id)
    expect(fs.readFileSync(file, 'utf8')).toMatch(/fix the bug[^]*added/)
    expect(fork.next).toEqual({ kind: 'restart', text: '' })
    o.stop(fork.id)
    await o.shutdown()
    // Its first message says where the conversation is, also after a restart.
    const next = await open(o.workspace.root)
    next.sendToSession(fork.id, 'go on')
    expect(runOf(next, fork.id).next).toMatchObject({ kind: 'restart', text: expect.stringMatching(/read it first: .*carry\.md\n\ngo on$/) as string })
    expect(itemsOf(next, fork.id).at(-1)).toEqual({ type: 'user_message', text: 'go on' })
    next.stop(fork.id)
    next.sendToSession(fork.id, 'and on')
    expect(runOf(next, fork.id).next).toMatchObject({ text: 'and on' })
    next.remove(fork.id)
    await eventually(() => fs.existsSync(file)).toBe(false)
    const side = runOf(next, await next.sideChat(id, 'why?'))
    expect(side.next).toMatchObject({ kind: 'restart', text: expect.stringMatching(/read it first[^]*why\?$/) as string })
    expect(side.carries).toBe(false)
    next.stop(side.id)
  })

  it('needs something the agent said', async () => {
    const o = await open()
    const { id } = addAgent(o)
    expect(o.canFork(id)).toBe(false)
    await expect(o.fork(id)).rejects.toThrow()
  })
})

describe('a rewind', () => {
  it('goes back to before a prompt, which comes back as a text; earlier ones still can', async () => {
    const o = await open()
    const { id } = claudeSession(o)
    const seq = seqOf(o, id, 'now add a test')
    expect(await o.rewind(id, seq, false)).toBe('now add a test')
    const run = runOf(o, id)
    const { session } = run.info
    expect(session).not.toBe('s0')
    // The agent comes back on it at once.
    expect([run.next, run.proc.began]).toContainEqual({ kind: 'resume', session, text: '' })
    expect(recordsIn(run.source[0]!)).toHaveLength(2)
    expect(itemsOf(o, id)).toMatchObject([{ text: 'fix the bug' }, { text: 'fixed it' }, { type: 'status' }])
    o.stop(id)
    await o.rewind(id, seqOf(o, id, 'fix the bug'), false)
    // Nothing is left of the conversation: the session starts a new one.
    expect(run.source).toEqual([null, 0])
    expect([run.next, run.proc.began]).toContainEqual({ kind: 'restart', text: '' })
    expect(run.info.session).toBeNull()
    o.stop(id)
  })

  it('is only for a prompt the agent has, of an agent at rest', async () => {
    const o = await open()
    const run = claudeSession(o)
    const { id } = run
    const seq = seqOf(o, id, 'now add a test')
    await expect(o.rewindCheck(id, o.chat(id)!.entries[1]!.seq)).rejects.toThrow()
    await expect(o.rewindCheck(id, 99)).rejects.toThrow('no longer exists')
    run.info.state = 'working'
    await expect(o.rewind(id, seq, false)).rejects.toThrow()
    run.info.state = 'stopped'
    const codex = claudeSession(o, { agent: 'codex' })
    await expect(o.rewindCheck(codex.id, seq)).rejects.toThrow()
    // Outside git there are no snapshots.
    expect(await o.rewindCheck(id, seq)).toEqual({ files: false })
    await expect(o.rewind(id, seq, true)).rejects.toThrow()
    expect(itemsOf(o, id)).toHaveLength(4)
  })

  it('clicked twice happens once', async () => {
    const o = await open()
    const { id } = claudeSession(o)
    const seq = seqOf(o, id, 'now add a test')
    const texts = await Promise.all([o.rewind(id, seq, false), o.rewind(id, seq, false)])
    expect(texts).toEqual(['now add a test', 'now add a test'])
    expect(itemsOf(o, id).filter((item) => item.type === 'status')).toHaveLength(1)
    o.stop(id)
  })

  it('hears nothing more of the reader of the old transcript', async () => {
    const o = await open()
    const agent = addAgent(o)
    const from = claudeSession(o)
    agent.run.chat.apply(from.chat.entries().map(({ key, item }) => ({ kind: 'upsert', key, item })))
    Object.assign(agent.run, { source: from.source })
    agent.run.info.session = 's0'
    await o.rewind(agent.id, seqOf(o, agent.id, 'now add a test'), false)
    const { source } = agent.run
    agent.writes({ kind: 'upsert', key: 'c:a9:0:t', item: { type: 'agent_text', text: 'late' } })
    expect(agent.run.source).toEqual(source)
    expect(JSON.stringify(itemsOf(o, agent.id))).not.toContain('late')
    o.stop(agent.id)
  })
})

describe('a rewind with files', () => {
  async function inRepository(): Promise<{ o: Orchestrator; run: Run; root: string; seq: number }> {
    const root = repo()
    write(root, { 'app/a.txt': 'before\n', 'docs/d.txt': 'docs\n' })
    const o = await open(root)
    const run = claudeSession(o)
    run.info.cwd = path.join(root, 'app')
    const seq = seqOf(o, run.id, 'now add a test')
    await checkpoints.capture(run.info.cwd, checkpoints.refName(run.id, seq))
    write(root, { 'app/a.txt': 'after\n', 'app/new.txt': 'new\n', 'docs/d.txt': 'changed\n' })
    return { o, run, root, seq }
  }

  it('brings back the session’s folder, keeps the present files under a ref, and says so', async () => {
    const { o, run, root, seq } = await inRepository()
    expect(await o.rewindCheck(run.id, seq)).toEqual({ files: true })
    await o.rewind(run.id, seq, true)
    expect(fs.readFileSync(path.join(root, 'app/a.txt'), 'utf8')).toBe('before\n')
    expect(fs.existsSync(path.join(root, 'app/new.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(root, 'docs/d.txt'), 'utf8')).toBe('changed\n')
    const note = itemsOf(o, run.id).at(-1) as { type: string; text: string }
    expect(note.type).toBe('status')
    const ref = /refs\/\S+?(?=[`'".,)]*(\s|$))/.exec(note.text)![0]
    expect(git(root, 'show', `${ref}:app/a.txt`)).toBe('after')
    o.stop(run.id)
  })

  it('brings no agent back that the user stops meanwhile; what is written meanwhile waits', async () => {
    const { o, run, seq } = await inRepository()
    const job = o.rewind(run.id, seq, true)
    await eventually(() => run.changing).toBe(true)
    o.sendToSession(run.id, 'then this')
    o.stop(run.id)
    await job
    expect(stateOf(o, run.id)).toBe('stopped')
    expect(o.chat(run.id)!.queued).toEqual(['then this'])
  })

  it('waits for other open sessions in the folder or around it, and names them', async () => {
    const { o, run, root, seq } = await inRepository()
    const other = (cwd: string, title: string): Run => {
      const agent = addAgent(o, { title, state: 'idle' })
      agent.run.info.cwd = cwd
      return agent.run
    }
    other(path.join(root, 'docs'), 'Docs')
    other(folder('elsewhere'), 'Elsewhere')
    const near = [other(path.join(root, 'app', 'ui'), 'Inside'), other(root, 'Top'), other(path.dirname(root), 'Around')]
    const refused = await o.rewind(run.id, seq, true).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(checkpoints.InUse)
    expect((refused as checkpoints.InUse).titles).toEqual(['Inside', 'Top', 'Around'])
    expect(itemsOf(o, run.id)).toHaveLength(4)
    expect(fs.readFileSync(path.join(root, 'app/a.txt'), 'utf8')).toBe('after\n')
    near.forEach(({ id }) => o.stop(id))
    await o.rewind(run.id, seq, true)
    expect(stateOf(o, run.id)).toBe('queued')
    o.stop(run.id)
  })

  it('has a snapshot of every prompt from before the agent took it', async () => {
    const root = repo()
    const o = await open(root)
    const { id, run } = addAgent(o)
    o.sendToSession(id, 'go')
    const seq = seqOf(o, id, 'go')
    run.proc.sent_at = null
    await eventually(() => git(root, 'for-each-ref', '--format=%(refname)')).toContain(checkpoints.refName(id, seq))
    o.remove(id)
    await eventually(() => git(root, 'for-each-ref', '--format=%(refname)')).not.toContain(id)
  })
  it('has that of its first prompt from the folder it works in, not from the main one', async () => {
    const root = repo()
    write(root, { 'only-here.txt': 'x' })
    const o = await open(root)
    const id = o.start({ ...RunSpec.default(), title: 'Totals', prompt: 'Add them.', placement: 'worktree' })
    // Something comes into its chat before it has its folder.
    o.setModel(id, 'opus')
    const ref = checkpoints.refName(id, seqOf(o, id, 'Add them.'))
    await eventually(() => git(root, 'for-each-ref', '--format=%(refname)')).toContain(ref)
    expect(git(root, 'ls-tree', '-r', '--name-only', ref)).not.toContain('only-here.txt')
    o.stop(id)
  })
})
