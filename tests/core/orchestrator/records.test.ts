import { folder } from '../util/sandbox'
import { WINDOWS } from '../util/windows'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import { addAgent, addEnded, eventually, itemsOf, open, runOf, sessionsOf, settings, stateOf, withTranscript } from './bench'
import * as liveRuns from '../../../src/core/config/live_runs'
import { MAX_LOADED_SESSIONS } from '../../../src/core/orchestrator/records'
import { COPY, FILE } from '../../../src/core/orchestrator/session_db'
import { damaged } from '../../../src/core/store'
import type { Orchestrator } from '../../../src/core/orchestrator'

const runsDir = (o: Orchestrator): string => o.workspace.store.runsDir()
const database = (o: Orchestrator): string => path.join(runsDir(o), FILE)
/** The session as a file, the way it was saved before there was a database. */
const fileOf = (o: Orchestrator, id: string): string => path.join(runsDir(o), `${id}.run.json`)

/** Looks into the database as another program. */
function sql(o: Orchestrator, text: string, ...values: (string | number)[]): Record<string, unknown>[] {
  const db = new DatabaseSync(database(o), { timeout: 1000 })
  try {
    return db.prepare(text).all(...values)
  } finally {
    db.close()
  }
}

/** What is saved of a session, with its chat; null: nothing. */
function saved(o: Orchestrator, id: string) {
  const [row] = sql(o, 'SELECT * FROM sessions WHERE id = ?', id)
  if (!row) return null
  const entries = sql(o, 'SELECT * FROM entries WHERE session = ? ORDER BY seq', row.no as number)
  return { ...JSON.parse(row.record as string), written: row.written as number, chat: { ...JSON.parse(row.chat as string), entries: entries.map((e) => ({ ...e, item: JSON.parse(e.item as string) })) } }
}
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
    sessionsOf(o).records.flush()
    const before = saved(o, other.id)!.written
    // Its last record comes while Cosmo quits.
    agent.run.proc.reader!.finish = async () => {
      agent.run.source = ['/r.jsonl', 7]
      agent.writes({ kind: 'upsert', key: 'k7', item: { type: 'agent_text', text: 'seven' } })
      agent.run.source = ['/r.jsonl', 7]
    }
    await o.shutdown()
    expect(saved(o, agent.id)).toMatchObject({ source: '/r.jsonl', source_offset: 7 })
    expect(JSON.stringify(saved(o, agent.id).chat)).toContain('seven')
    expect(saved(o, other.id)!.written).toBe(before)
  })

  it('twice is quitting once', async () => {
    const o = await open()
    expect(o.shutdown()).toBe(o.shutdown())
    expect(o.detach()).toBe(o.shutdown())
  })
})

describe('a record', () => {
  it('is written only when something changed, and of the chat only what did', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    const { records } = sessionsOf(o)
    for (const text of ['one', 'two']) run.chat.push({ type: 'status', text })
    records.flush()
    const first = saved(o, id)!
    sessionsOf(o).touch(run)
    records.flush()
    expect(saved(o, id)!.written).toBe(first.written)
    // Marks what is not written again.
    sql(o, "UPDATE entries SET ts = 7")
    run.chat.push({ type: 'status', text: 'three' })
    records.flush()
    const { written, chat } = saved(o, id)!
    expect(written).toBeGreaterThan(first.written)
    expect(chat.entries.map(({ ts, item }: { ts: number; item: { text: string } }) => [item.text, ts === 7])).toEqual([['one', true], ['two', true], ['three', false]])
    expect(chat.next_seq).toBe(3)
  })

  it('has the chat as it is after a rewind', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    for (const text of ['one', 'two', 'three']) run.chat.push({ type: 'status', text })
    sessionsOf(o).records.flush()
    run.chat.truncate(1)
    run.chat.push({ type: 'status', text: 'other' })
    const next = await reopen(o)
    expect(itemsOf(next, id).map((item) => 'text' in item && item.text)).toEqual(['one', 'other'])
  })

  // Windows lets nobody delete a file that is open.
  it.skipIf(WINDOWS)('that could not be written is written later, whole', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    const { records } = sessionsOf(o)
    run.chat.push({ type: 'status', text: 'before' })
    records.flush()
    fs.rmSync(runsDir(o), { recursive: true })
    fs.writeFileSync(runsDir(o), 'in the way')
    run.chat.push({ type: 'status', text: 'x' })
    records.flush()
    fs.rmSync(runsDir(o))
    await o.shutdown()
    expect(saved(o, id)!.chat.entries).toHaveLength(2)
  })

  it.skipIf(WINDOWS)('is written whole into a new file when somebody deleted the old one', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    run.chat.push({ type: 'status', text: 'one' })
    sessionsOf(o).records.flush()
    fs.rmSync(runsDir(o), { recursive: true })
    run.chat.push({ type: 'status', text: 'two' })
    sessionsOf(o).records.flush()
    expect(saved(o, id)!.chat.entries).toHaveLength(2)
  })

  it('that another Cosmo wrote meanwhile is not mixed with it', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    for (const text of ['one', 'two']) run.chat.push({ type: 'status', text })
    sessionsOf(o).records.flush()
    sql(o, 'UPDATE sessions SET written = written + 1')
    sql(o, `UPDATE entries SET item = '{"type":"status","text":"theirs"}'`)
    run.chat.push({ type: 'status', text: 'three' })
    sessionsOf(o).records.flush()
    expect(saved(o, id)!.chat.entries.map(({ item }: { item: { text: string } }) => item.text)).toEqual(['one', 'two', 'three'])
  })

  it('keeps a name the user gave; until then a session has its agent’s title', async () => {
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
    const record = JSON.parse(sql(o, 'SELECT record FROM sessions')[0]!.record as string)
    Object.assign(record, { state: 'dreaming', new_field: [1] })
    Object.assign(record.spec.seat, { effort: 'cosmic', permission: 'telepathy' })
    sql(o, 'UPDATE sessions SET record = ?', JSON.stringify(record))
    sql(o, `INSERT INTO entries (session, seq, ts, key, item) VALUES (1, 99, 1, 'x', '{"type":"hologram"}')`)
    sql(o, 'ALTER TABLE sessions ADD COLUMN later TEXT')
    sql(o, 'PRAGMA user_version = 9')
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
    const plant = 'INSERT INTO sessions (id, record, written) SELECT ?, replace(record, id, ?), 1 FROM sessions WHERE id = ?'
    sql(o, plant, 'planted', '../../elsewhere', id)
    sql(o, plant, '../../elsewhere', '../../elsewhere', id)
    const next = await open(o.workspace.root)
    expect(next.runs().map((run) => run.id)).toEqual([id])
  })

  it('with a link in the place of the database leaves alone what the link names', async () => {
    const o = await open()
    await o.shutdown()
    const mine = path.join(folder('elsewhere'), 'mine')
    fs.writeFileSync(mine, '')
    fs.rmSync(database(o), { force: true })
    fs.symlinkSync(mine, database(o))
    const next = await open(o.workspace.root)
    const { id } = addAgent(next)
    sessionsOf(next).records.flush()
    expect(fs.readFileSync(mine, 'utf8')).toBe('')
    expect(fs.lstatSync(database(o)).isFile()).toBe(true)
    expect(saved(next, id)).not.toBeNull()
  })
})

describe('a session that is a file', () => {
  /** As Cosmo wrote them before: the record with the chat in it. */
  const asFile = (o: Orchestrator, id: string, texts: string[], more: object = {}): void => {
    const { written, chat, ...record } = saved(o, id)!
    const entries = texts.map((text, seq) => ({ seq, ts: 1, item: { type: 'agent_text', text } }))
    fs.writeFileSync(fileOf(o, id), JSON.stringify({ ...record, ...more, chat: { entries, next_seq: texts.length, skipped: [] } }))
  }
  const textsOf = (o: Orchestrator, id: string) => itemsOf(o, id).map((item) => 'text' in item && item.text)

  it('is taken over once, and the file stays as it was', async () => {
    const o = await open()
    const { id } = addEnded(o)
    sessionsOf(o).touch(runOf(o, id))
    await o.shutdown()
    asFile(o, id, ['one', 'two'])
    fs.rmSync(database(o))
    const file = fs.readFileSync(fileOf(o, id), 'utf8')
    const next = await open(o.workspace.root)
    expect(textsOf(next, id)).toEqual(['one', 'two'])
    runOf(next, id).chat.push({ type: 'agent_text', text: 'three' })
    const third = await reopen(next)
    expect(textsOf(third, id)).toEqual(['one', 'two', 'three'])
    expect(fs.readFileSync(fileOf(o, id), 'utf8')).toBe(file)
    // An earlier version went on with it.
    asFile(o, id, ['one', 'two', 'else'])
    const later = Date.now() / 1000 + 10
    fs.utimesSync(fileOf(o, id), later, later)
    expect(textsOf(await reopen(third), id)).toEqual(['one', 'two', 'else'])
  })

  it('goes with its session, and one that is broken or has another name is none', async () => {
    const o = await open()
    const { id } = addEnded(o)
    sessionsOf(o).touch(runOf(o, id))
    await o.shutdown()
    asFile(o, id, ['one'])
    fs.rmSync(database(o))
    fs.writeFileSync(fileOf(o, 'broken'), '{')
    fs.copyFileSync(fileOf(o, id), fileOf(o, 'planted'))
    const next = await open(o.workspace.root)
    expect(next.runs().map((run) => run.id)).toEqual([id])
    next.remove(id)
    expect((await reopen(next)).runs()).toEqual([])
    expect(fs.existsSync(fileOf(o, id))).toBe(false)
  })
})

describe('a damaged database', () => {
  const spoil = (o: Orchestrator): void => fs.writeFileSync(database(o), 'no database at all, but long enough to be looked at '.repeat(40))

  it('is kept aside, told of, and replaced by the copy of the last day', async () => {
    const o = await open()
    const { id } = addEnded(o)
    runOf(o, id).chat.push({ type: 'agent_text', text: 'hello' })
    await o.shutdown()
    fs.copyFileSync(database(o), path.join(runsDir(o), COPY))
    spoil(o)
    const told: string[] = []
    onTestFinished(damaged.on('file', ({ file }) => void told.push(path.basename(file))))
    const next = await open(o.workspace.root)
    expect(itemsOf(next, id)).toEqual([{ type: 'agent_text', text: 'hello' }])
    expect(told).toEqual([FILE])
    expect(fs.readdirSync(runsDir(o)).filter((name) => name.includes('corrupt'))).toHaveLength(1)
  })

  it('without a copy starts anew, and what is open is saved whole', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    run.chat.push({ type: 'status', text: 'one' })
    sessionsOf(o).records.flush()
    await sessionsOf(o).records.close()
    spoil(o)
    run.chat.push({ type: 'status', text: 'two' })
    sessionsOf(o).records.flush()
    expect(saved(o, id)!.chat.entries).toHaveLength(2)
  })

  it('is what the copy is for: one is made a day after the last', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    sessionsOf(o).records.flush()
    const copy = path.join(runsDir(o), COPY)
    expect(fs.existsSync(copy)).toBe(false)
    await sessionsOf(o).records.close()
    fs.writeFileSync(copy, '')
    fs.utimesSync(copy, 1, 1)
    run.chat.push({ type: 'status', text: 'one' })
    sessionsOf(o).records.flush()
    await sessionsOf(o).records.close()
    const db = new DatabaseSync(copy)
    expect(db.prepare('SELECT id FROM sessions').all()).toMatchObject([{ id }])
    db.close()
  })
})

describe('opening', () => {
  it('reads the newest records and the ones that ran, however old; a broken one takes no place', async () => {
    const o = await open()
    const ids = Array.from({ length: MAX_LOADED_SESSIONS + 3 }, () => addEnded(o).id)
    ids.forEach((id) => sessionsOf(o).touch(runOf(o, id)))
    await o.shutdown()
    const first = Date.now() / 1000 - 100_000
    ids.forEach((id, i) => sql(o, 'UPDATE sessions SET written = ? WHERE id = ?', Math.floor(first) + i, id))
    liveRuns.set(o.workspace.root, [ids[0]!])
    sql(o, "INSERT INTO sessions (id, record, written) VALUES ('broken', '{', ?)", Date.now())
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
