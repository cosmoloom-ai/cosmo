import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAgent, addEnded, eventually, itemsOf, open, runOf, sessionsOf, settings, stateOf, withTranscript } from './bench'
import * as liveRuns from '../../../src/core/config/live_runs'
import { MAX_LOADED_SESSIONS } from '../../../src/core/orchestrator/records'
import type { Orchestrator } from '../../../src/core/orchestrator'

const fileOf = (o: Orchestrator, id: string): string => path.join(o.workspace.store.runsDir(), `${id}.run.json`)
const saved = (o: Orchestrator, id: string) => JSON.parse(fs.readFileSync(fileOf(o, id), 'utf8'))
const reopen = async (o: Orchestrator): Promise<Orchestrator> => {
  await o.shutdown()
  return open(o.workspace.root)
}

describe('quitting', () => {
  it('keeps what ran for the next start; what the user stopped stays stopped', async () => {
    const o = await open()
    const [runs, stopped] = [addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' })]
    withTranscript(runs.run)
    o.stop(stopped.id)
    const next = await reopen(o)
    expect(saved(o, runs.id)).toMatchObject({ state: 'working', session: runs.run.info.session })
    expect(next.run(runs.id)).toMatchObject({ state: 'stopped', resumable: true })
    expect([runs, stopped].map(({ id }) => runOf(next, id).interrupted)).toEqual([true, false])
    expect(next.wantsReopen(runs.id)).toBe(true)
    // Not before the user trusts the workspace: its files name what would start.
    expect(next.resumeInterrupted()).toBe(0)
    const { setTrusted } = await import('../../../src/core/config/workspace_trust')
    setTrusted(o.workspace.root, true)
    expect(next.resumeInterrupted()).toBe(1)
    expect(runOf(next, runs.id).next).toMatchObject({ kind: 'resume', text: '' })
    next.stop(runs.id)
  })

  it('saves where the reader stopped with the chat it made, and writes nothing that is saved already', async () => {
    const o = await open()
    const agent = addAgent(o, { state: 'working' })
    const other = addEnded(o)
    sessionsOf(o).touch(other)
    await sessionsOf(o).saver.flush()
    fs.rmSync(fileOf(o, other.id))
    // Its last record comes while Cosmo quits.
    agent.run.proc.reader!.finish = async () => {
      agent.run.source = ['/r.jsonl', 7]
      agent.writes({ kind: 'upsert', key: 'k7', item: { type: 'agent_text', text: 'seven' } })
      agent.run.source = ['/r.jsonl', 7]
    }
    await o.shutdown()
    expect(saved(o, agent.id)).toMatchObject({ source: '/r.jsonl', source_offset: 7 })
    expect(JSON.stringify(saved(o, agent.id).chat)).toContain('seven')
    expect(fs.existsSync(fileOf(o, other.id))).toBe(false)
  })

  it('twice is quitting once', async () => {
    const o = await open()
    expect(o.shutdown()).toBe(o.shutdown())
    expect(o.detach()).toBe(o.shutdown())
  })
})

describe('a record', () => {
  it('is written only when something changed, and leaves no other file', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    const { saver } = sessionsOf(o)
    await saver.flush()
    const before = fs.statSync(fileOf(o, id))
    sessionsOf(o).touch(run)
    await saver.flush()
    expect(fs.statSync(fileOf(o, id)).ino).toBe(before.ino)
    run.chat.push({ type: 'status', text: 'x' })
    await saver.flush()
    expect(fs.statSync(fileOf(o, id)).ino).not.toBe(before.ino)
    expect(fs.readdirSync(o.workspace.store.runsDir()).filter((name) => name.includes('tmp'))).toEqual([])
  })

  it('that could not be written is written later, whole', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    const { saver, ws } = sessionsOf(o)
    await saver.flush()
    fs.rmSync(ws.store.runsDir(), { recursive: true })
    fs.writeFileSync(ws.store.runsDir(), 'in the way')
    run.chat.push({ type: 'status', text: 'x' })
    await saver.flush()
    fs.rmSync(ws.store.runsDir())
    // Now only the file itself cannot be replaced: nothing half done stays beside it.
    fs.mkdirSync(fileOf(o, id), { recursive: true })
    sessionsOf(o).touch(run)
    await saver.flush()
    expect(fs.readdirSync(ws.store.runsDir())).toEqual([path.basename(fileOf(o, id))])
    fs.rmdirSync(fileOf(o, id))
    await o.shutdown()
    expect(saved(o, id).chat.entries).toHaveLength(1)
  })

  it('keeps a name the user gave; until then a plain session has its agent’s title', async () => {
    const o = await open()
    const { id, writes } = addAgent(o)
    writes({ kind: 'title', text: 'Fix the login flow', custom: false })
    await eventually(() => o.run(id)!.title).toBe('Fix the login flow')
    o.rename(id, ' Login ')
    writes({ kind: 'title', text: 'Something else', custom: false })
    expect(() => o.rename(id, ' ')).toThrow('name is empty')
    const next = await reopen(o)
    expect(next.run(id)!.title).toBe('Login')
    expect(saved(o, id)).toMatchObject({ renamed: true, spec: { title: 'Login' } })
  })

  it('keeps an effort and a model picked for the next start', async () => {
    const o = await open()
    const { id } = addEnded(o)
    expect(o.canChangeLive(id)).toEqual({ model: false, effort: false, access: false })
    expect(o.setEffort(id, 'high')).toBe('next_resume')
    expect(o.setModel(id, 'claude-opus-5-5')).toBe('next_resume')
    expect(() => o.setModel(id, 'a b')).toThrow('not a model name')
    expect(() => o.setEffort('nobody', 'low')).toThrow('no longer exists')
    expect(o.run(id)).toMatchObject({ effort: 'high', model: 'claude-opus-5-5' })
    const next = await reopen(o)
    expect(next.run(id)).toMatchObject({ effort: 'high', model: 'claude-opus-5-5' })
  })
})

describe('a record from elsewhere', () => {
  it('of a newer Cosmo keeps what this one knows', async () => {
    const o = await open()
    const { store } = o.workspace
    const run = addEnded(o, 'done')
    const { id } = run
    run.chat.push({ type: 'agent_text', text: 'hello' })
    sessionsOf(o).touch(run)
    await o.shutdown()
    const record = saved(o, id)
    Object.assign(record, { state: 'dreaming', new_field: [1] })
    Object.assign(record.spec.seat, { effort: 'cosmic', permission: 'telepathy' })
    record.chat.entries.push({ seq: 99, key: 'x', ts: 1, item: { type: 'hologram' } })
    fs.writeFileSync(fileOf(o, id), JSON.stringify(record))
    const next = await open(o.workspace.root)
    expect(next.run(id)).toMatchObject({ title: 't', state: 'stopped', permission: 'cli' })
    expect(itemsOf(next, id)).toContainEqual({ type: 'agent_text', text: 'hello' })
    expect(fs.readdirSync(store.runsDir()).filter((name) => name.includes('corrupt'))).toEqual([])
  })

  it('under another name than its own is none: the id is part of paths', async () => {
    const o = await open()
    const { id } = addEnded(o)
    sessionsOf(o).touch(runOf(o, id))
    await o.shutdown()
    fs.writeFileSync(fileOf(o, 'planted'), JSON.stringify({ ...saved(o, id), id: '../../elsewhere' }))
    const next = await open(o.workspace.root)
    expect(next.runs().map((run) => run.id)).toEqual([id])
  })

  it('with a link in the place of its unfinished file leaves alone what the link names', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    await sessionsOf(o).saver.flush()
    const mine = path.join(folder('elsewhere'), 'mine')
    fs.writeFileSync(mine, 'mine')
    fs.symlinkSync(mine, `${fileOf(o, id)}.tmp~`)
    run.chat.push({ type: 'status', text: 'x' })
    await sessionsOf(o).saver.flush()
    expect(fs.readFileSync(mine, 'utf8')).toBe('mine')
    expect(fs.lstatSync(fileOf(o, id)).isFile()).toBe(true)
    expect(saved(o, id).chat.entries).toHaveLength(1)
  })
})

describe('opening', () => {
  it('reads the newest records and the ones that ran, however old; a broken file takes no place', async () => {
    const o = await open()
    const ids = Array.from({ length: MAX_LOADED_SESSIONS + 3 }, () => addEnded(o).id)
    ids.forEach((id) => sessionsOf(o).touch(runOf(o, id)))
    await o.shutdown()
    const first = Date.now() / 1000 - 100_000
    ids.forEach((id, i) => fs.utimesSync(fileOf(o, id), first + i, first + i))
    liveRuns.set(o.workspace.root, [ids[0]!])
    fs.writeFileSync(fileOf(o, 'broken'), '{')
    const next = await open(o.workspace.root)
    expect(next.runs()).toHaveLength(MAX_LOADED_SESSIONS)
    expect(next.run(ids[0]!)).not.toBeNull()
    expect(ids.slice(1, 4).map((id) => next.run(id))).toEqual([null, null, null])
    expect(ids.slice(4).every((id) => next.run(id))).toBe(true)
  })

  it('reads no chat until somebody looks', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    run.chat.push({ type: 'agent_text', text: 'hello' })
    run.chat.push({ type: 'permission_request', id: 'p', tool: 'Bash', detail: '', state: 'pending' })
    const next = await reopen(o)
    expect(next.runs()).toHaveLength(1)
    const sources = next.activitySources()
    next.tick()
    next.setViewing(id, true)
    next.sleepIn(next.workspace.root)
    expect(runOf(next, id).chatLoaded).toBe(false)
    expect(sources[0]!.chat.entries()).toHaveLength(2)
    // The agent is gone: nobody waits for that answer.
    expect(itemsOf(next, id)[1]).toMatchObject({ state: 'expired' })
  })

  it('never puts a planted session id into the arguments', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    run.info.session = 's-1 & calc'
    const next = await reopen(o)
    expect(next.run(id)).toMatchObject({ session: null, resumable: false })
    const agent = addAgent(next)
    agent.says({ kind: 'session_id', value: '%PATH%' })
    expect(next.run(agent.id)!.session).toBeNull()
    agent.says({ kind: 'session_id', value: '27000edd-8c7b-4ac5-a076-8c92e8d63fb7' })
    expect(next.run(agent.id)!.session).toBe('27000edd-8c7b-4ac5-a076-8c92e8d63fb7')
  })

  it('never lets a session start in a folder that is gone or not of this workspace', async () => {
    const o = await open()
    const [gone, foreign, fine] = [addEnded(o), addEnded(o), addEnded(o)]
    gone.info.cwd = path.join(o.workspace.root, 'gone')
    foreign.info.cwd = folder('elsewhere')
    for (const run of [gone, foreign, fine]) sessionsOf(o).touch(run)
    const next = await reopen(o)
    expect(sessionsOf(next).cannotStart(runOf(next, fine.id))).toBeNull()
    for (const [{ id }, why] of [[gone, 'no longer exists'], [foreign, 'outside this workspace']] as const) {
      expect(next.reopen(id)).toBe(false)
      expect(() => next.sendToSession(id, 'hello')).toThrow(why)
      expect(stateOf(next, id)).toBe('stopped')
      expect(itemsOf(next, id)).toContainEqual({ type: 'status', text: expect.stringContaining(why) as string })
    }
  })
})

describe('the runs of a workspace', () => {
  it('that run are noted outside it, so that only those come back', async () => {
    const o = await open()
    const { id } = addAgent(o, { state: 'working' })
    const { says } = addAgent(o)
    says({ kind: 'turn_started' })
    await eventually(() => liveRuns.get(o.workspace.root)).toContain(id)
    o.stop(id)
    await eventually(() => liveRuns.get(o.workspace.root)).not.toContain(id)
  })

  it('answer for one that is not there', async () => {
    const o = await open(undefined, settings())
    expect([o.run('x'), o.chat('x'), o.terminal('x'), o.chatSince('x', 0), o.accountOf('x')]).toEqual([null, null, null, null, null])
    expect(await o.log('x')).toEqual([])
    expect(o.remove('x')).toEqual([])
    o.stop('x')
    o.skipContinue('x')
  })
})
