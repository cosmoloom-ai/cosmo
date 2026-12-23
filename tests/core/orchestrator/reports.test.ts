import { git, repo } from '../util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAgent, eventually, itemsOf, open, runOf, settle, stateOf, withTranscript } from './bench'
import * as bus from '../../../src/core/bus'
import { setTrusted } from '../../../src/core/config/workspace_trust'
import * as inbox from '../../../src/core/inbox'
import { type Orchestrator, RunSpec } from '../../../src/core/orchestrator'
import * as tasks from '../../../src/core/tasks'
import { Task } from '../../../src/core/tasks'

const done = (o: Orchestrator, id: string, body: string, failed = false): void =>
  bus.post(o.workspace.store, { ...bus.Envelope.new_('done', 'lead', body), from_run: id, failed })
/** Reports and ends, in the order they are told. */
function heard(o: Orchestrator): object[] {
  const all: object[] = []
  o.on('report', (report) => all.push(report))
  o.on('ended', (end) => all.push(end))
  return all
}

describe('an agent that reports', () => {
  it('is heard; its session stays, and its task goes to review', async () => {
    const o = await open()
    const { store } = o.workspace
    const all = heard(o)
    const task = tasks.add(store, Task.new_('Build', 'it'))
    const { id, screen } = addAgent(o, { task_id: task.id, state: 'working' })
    done(o, id, ' It works. ')
    await eventually(() => all).toEqual([{ id, ok: true, text: 'It works.' }])
    expect(o.reportOf(id)).toEqual({ ok: true, text: 'It works.' })
    expect(tasks.load(store)[0]!.status).toBe('review')
    screen.exit(true)
    await eventually(() => all).toHaveLength(2)
    expect(all[1]).toEqual({ id, state: 'done', reported: true })
    // What the user says after it makes it old.
    o.sendToSession(id, 'more')
    expect(o.reportOf(id)).toBeNull()
    o.stop(id)
  })

  it('that it could not do its work leaves the task where it is, also when it then ends well', async () => {
    const o = await open()
    const { store } = o.workspace
    const task = tasks.add(store, Task.new_('Build', 'it'))
    const lead = addAgent(o, { task_id: task.id, state: 'working' })
    const helper = addAgent(o, { parent: lead.id, state: 'working' })
    done(o, helper.id, 'no network', true)
    await eventually(() => bus.hasUnread(store, lead.id)).toBe(true)
    expect(bus.takeMailbox(store, lead.id)).toMatchObject([{ kind: 'done', failed: true, body: 'no network' }])
    done(o, lead.id, 'I may not write here', true)
    await eventually(() => o.reportOf(lead.id)).toEqual({ ok: false, text: 'I may not write here' })
    expect(inbox.load(store)).toMatchObject([{ kind: 'error', body: 'I may not write here' }])
    lead.screen.exit(true)
    await eventually(() => stateOf(o, lead.id)).toBe('done')
    expect(tasks.load(store)[0]!.status).not.toBe('review')
    expect(itemsOf(o, lead.id).filter((item) => item.type === 'done')).toEqual([{ type: 'done', summary: 'I may not write here', ok: false }])
    // The next attempt can still bring it there.
    o.sendToSession(lead.id, 'now you may')
    done(o, lead.id, 'built')
    await eventually(() => tasks.load(store)[0]!.status).toBe('review')
    o.stop(lead.id)
  })
})

describe('the end of a session', () => {
  it('is told once, after its report, and not when it sleeps or goes on by itself', async () => {
    const o = await open()
    const all = heard(o)
    const [reports, fails, stopped, sleeps, goesOn] = Array.from({ length: 5 }, () => addAgent(o, { state: 'working' }))
    withTranscript(sleeps!.run)
    done(o, reports!.id, 'built')
    reports!.screen.exit(true)
    fails!.screen.exit(false)
    o.stop(stopped!.id)
    o.stop(stopped!.id)
    o['lifecycle'].hibernate(sleeps!.run)
    o.sendFromChat(goesOn!.id, 'and this', false)
    goesOn!.screen.exit(true)
    await eventually(() => all).toHaveLength(4)
    await eventually(() => o.chat(goesOn!.id)!.queued).toEqual([])
    await settle()
    const of = ({ id }: { id: string }): object[] => all.filter((one) => 'id' in one && one.id === id)
    expect(of(reports!)).toEqual([{ id: reports!.id, ok: true, text: 'built' }, { id: reports!.id, state: 'done', reported: true }])
    expect(of(fails!)).toEqual([{ id: fails!.id, state: 'failed', reported: false }])
    expect(of(stopped!)).toEqual([{ id: stopped!.id, state: 'stopped', reported: false }])
    o.stop(goesOn!.id)
  })

  it('that comes without a report is no word that the work is done; the user sees that it ended', async () => {
    const o = await open()
    const all = heard(o)
    const [silent, later] = [addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' })]
    // What it reported was about the work before the user's last message.
    done(o, later.id, 'built')
    await eventually(() => o.reportOf(later.id)).not.toBeNull()
    later.writes({ kind: 'user_seen', key: 'u2', text: 'now the tests' })
    for (const { screen } of [silent, later]) screen.exit(true)
    await eventually(() => all.filter((one) => 'reported' in one)).toHaveLength(2)
    expect(all).toContainEqual({ id: silent.id, state: 'done', reported: false })
    expect(all).toContainEqual({ id: later.id, state: 'done', reported: false })
    expect(itemsOf(o, silent.id)).toContainEqual({ type: 'done', summary: '', ok: true })
  })
})

describe('a run from a branch', () => {
  const from = (base: string) => ({ ...RunSpec.default(), title: 'Cart totals', prompt: 'Add them.', placement: 'worktree' as const, base })

  it('gets a worktree of its own that starts there', async () => {
    const root = repo()
    git(root, 'checkout', '-q', '-b', 'mission')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'step one')
    git(root, 'checkout', '-q', 'main')
    const o = await open(root)
    const id = o.start(from('mission'))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\/cart-totals/)
    const { cwd } = o.run(id)!
    expect(cwd).not.toBe(root)
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('step one')
    o.stop(id)
  })

  it('works in the project\'s own folder there when the project is a folder of the repository', async () => {
    const root = repo()
    const web = path.join(root, 'packages/web')
    fs.mkdirSync(web, { recursive: true })
    fs.writeFileSync(path.join(web, 'page.ts'), 'export {}\n')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'web')
    fs.mkdirSync(path.join(web, '.cosmo'), { recursive: true })
    fs.writeFileSync(path.join(web, '.cosmo/worktree.json'), JSON.stringify({ setup: ['pwd > setup.txt'] }))
    setTrusted(web, true)
    const o = await open(web)
    const id = o.start(from('main'))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\/cart-totals/)
    const { cwd } = o.run(id)!
    expect(cwd).toMatch(/[\\/]packages[\\/]web$/)
    expect(cwd.startsWith(root)).toBe(false)
    await eventually(() => fs.existsSync(path.join(cwd, 'setup.txt')) && fs.readFileSync(path.join(cwd, 'setup.txt'), 'utf8')).toMatch(/packages[\\/]web\s*$/)
    o.stop(id)
  })

  it('has none for a folder the repository around it does not know', async () => {
    const root = repo()
    const other = path.join(root, 'notes')
    fs.mkdirSync(other)
    const o = await open(other)
    const [asked, plain] = [o.start(from('main')), o.start({ ...from('main'), base: null })]
    await eventually(() => stateOf(o, asked)).toBe('failed')
    await eventually(() => o.run(plain)!.cwd).toBe(fs.realpathSync(other))
    expect(o.run(plain)!.branch).toBeNull()
    o.stop(plain)
  })

  it('fails where it cannot have one, and never works in the main folder', async () => {
    const root = repo()
    const [inRepository, elsewhere] = [await open(root), await open()]
    const runs = [[inRepository, inRepository.start(from('no-such-branch'))], [elsewhere, elsewhere.start(from('main'))]] as const
    for (const [o, id] of runs) {
      await eventually(() => stateOf(o, id)).toBe('failed')
      expect(runOf(o, id).command).toEqual([])
    }
  })
})

describe('two agents on one task', () => {
  it('get a worktree each while the other works, and one that comes later goes on in the last one', async () => {
    const root = repo()
    const o = await open(root)
    const task = tasks.add(o.workspace.store, Task.new_('Cart totals', 'Add them.'))
    const start = (): string => o.start({ ...RunSpec.default(), title: 'Cart totals', prompt: 'Add them.', placement: 'worktree', is_leader: true, task_id: task.id })
    const [first, second] = [start(), start()]
    await eventually(() => [first, second].every((id) => o.run(id)!.branch !== null)).toBe(true)
    expect(o.run(first)!.cwd).not.toBe(o.run(second)!.cwd)
    expect([first, second].map((id) => o.run(id)!.cwd)).not.toContain(root)
    o.stop(first)
    o.stop(second)
    const third = start()
    await eventually(() => o.run(third)!.branch).not.toBeNull()
    expect([first, second].map((id) => o.run(id)!.cwd)).toContain(o.run(third)!.cwd)
    o.stop(third)
  })
})

describe('the tokens of a session', () => {
  it('are all its requests, each once, with those of its subagents', async () => {
    const o = await open()
    const { id, run } = addAgent(o)
    expect(await o.tokens(id)).toBeNull()
    const request = (id: string, input: number, output: number): object => {
      const usage = { input_tokens: input, output_tokens: output, cache_read_input_tokens: 100 }
      return { type: 'assistant', requestId: `r-${id}`, timestamp: new Date().toISOString(), message: { id, model: 'claude-opus-5-5', usage } }
    }
    // One reply is written as several records with the counts so far.
    const file = withTranscript(run, [request('m1', 10, 1), request('m1', 10, 5), request('m2', 20, 7)])
    expect(await o.tokens(id)).toEqual({ input: 30, output: 12, cache_read: 200, cache_write: 0 })
    const subagents = `${file.replace(/\.jsonl$/, '')}/subagents`
    fs.mkdirSync(subagents, { recursive: true })
    fs.writeFileSync(`${subagents}/agent-1.jsonl`, `${JSON.stringify(request('m9', 1000, 1))}\n`)
    fs.appendFileSync(file, `${JSON.stringify(request('m3', 1, 1))}\n`)
    expect(await o.tokens(id)).toEqual({ input: 1031, output: 14, cache_read: 400, cache_write: 0 })
    expect(await o.tokens('nobody')).toBeNull()
  })
})
