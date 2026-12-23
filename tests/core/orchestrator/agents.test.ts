import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventually, itemsOf, open, runOf, settings, stateOf } from './bench'
import { agent, useCli } from './programs'
import { workspace_trust } from '../../../src/core/config'
import * as crews from '../../../src/core/crew'
import { Crew, Seat } from '../../../src/core/crew'
import * as inbox from '../../../src/core/inbox'
import { type Orchestrator, RunSpec, RunState } from '../../../src/core/orchestrator'
import { processAlive } from '../../../src/core/pid'
import * as trust from '../../../src/core/trust'

// Whole runs: a stand-in agent in a real terminal, which talks to Cosmo through the `cosmo` command.
useCli()

const task = (more: Partial<RunSpec> = {}): RunSpec => ({ ...RunSpec.default(), title: 'e2e', prompt: 'test', is_leader: true, ...more })
const plain = (): RunSpec => task({ title: 'Claude Code session', prompt: '', plain: true })
const start = async (script: string, spec = task()): Promise<{ o: Orchestrator; id: string; root: string }> => {
  const o = await open(folder('ws'), settings(agent('claude', script)))
  return { o, id: o.start(spec), root: o.workspace.root }
}
const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [])
const release = (root: string, name: string): void => fs.writeFileSync(path.join(root, name), '')

describe('an agent', () => {
  it('asks the user, gets the answer, and reports', async () => {
    const { o, id } = await start(`console.log(cosmo(['ask', '--wait', 'Pick A or B?'])); cosmo(['done', 'picked'])`)
    await eventually(() => stateOf(o, id)).toBe('waiting')
    const [question] = inbox.load(o.workspace.store)
    expect(question).toMatchObject({ kind: 'question', run_id: id, body: 'Pick A or B?' })
    o.answer(question!.id, 'A')
    await eventually(() => stateOf(o, id)).toBe('done')
    expect((await o.log(id)).join('\n')).toContain('<cosmo from="user" kind="reply">')
    expect(inbox.load(o.workspace.store)).toContainEqual(expect.objectContaining({ kind: 'report', body: 'picked' }))
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'ask', state: 'answered', reply: 'A' }))
  })

  it('starts a helper and gets its report, which the user is not bothered with', async () => {
    const { o, id } = await start(`
      if (process.env.COSMO_PARENT) return void cosmo(['done', 'helped'])
      cosmo(['spawn', 'claude', 'help me'])
      console.log(cosmo(['wait', '--timeout', '60']))
      cosmo(['done', 'leader done'])`)
    await eventually(() => stateOf(o, id)).toBe('done')
    const helper = o.runs().find((run) => run.parent === id)!
    await eventually(() => stateOf(o, helper.id)).toBe('done')
    expect((await o.log(id)).join('\n')).toMatch(/kind="done"[^]*helped/)
    expect(inbox.load(o.workspace.store).map((item) => item.body)).toEqual(['leader done'])
  })

  it('that cannot do its work says so', async () => {
    const { o, id } = await start(`cosmo(['done', '--failed', 'no network'])`)
    const reports: object[] = []
    o.on('report', (report) => reports.push(report))
    await eventually(() => stateOf(o, id)).toBe('done')
    expect(reports).toEqual([{ id, ok: false, text: 'no network' }])
    expect(o.reportOf(id)).toEqual({ ok: false, text: 'no network' })
    expect(fs.readFileSync(path.join(o.workspace.store.runsDir(), `${id}.prompt.md`), 'utf8')).toContain('cosmo done --failed "why"')
  })

  it('waits for Allow or Deny through Claude’s hook', async () => {
    const { o, id, root } = await start(`
      note('out.txt', hook({ hook_event_name: 'PermissionRequest', session_id: 's-1', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }))`)
    await eventually(() => o.run(id)!.state).toBe('waiting')
    const item = inbox.load(o.workspace.store).find((one) => one.permission !== null)!
    const command = expect.stringContaining('rm -rf build') as string
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'permission_request', tool: 'Bash', detail: command }))
    o.answer(item.id, 'Approved. Go ahead.')
    await eventually(() => stateOf(o, id)).toBe('done')
    expect(lines(path.join(root, 'out.txt')).join()).toContain('"behavior":"allow"')
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'permission_request', state: 'allowed' }))
    expect(inbox.load(o.workspace.store).find((one) => one.id === item.id)!.state).toBe('answered')
  })

  it('takes everything it started along when it is stopped', async () => {
    const { o, id, root } = await start(`
      const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      note('pid.txt', String(child.pid))
      setInterval(() => {}, 1000)`)
    await eventually(() => lines(path.join(root, 'pid.txt'))).toHaveLength(1)
    const pid = Number(lines(path.join(root, 'pid.txt'))[0])
    expect(processAlive(pid)).toBe(true)
    o.stop(id)
    await eventually(() => processAlive(pid)).toBe(false)
  })

  it('and its end are told to the workspace’s plugins', async () => {
    const root = folder('ws')
    workspace_trust.setTrusted(root, true)
    const o = await open(root, settings(agent('claude', '')))
    const plugin = path.join(o.workspace.store.pluginsDir(), 'watch')
    fs.mkdirSync(plugin, { recursive: true })
    const hooks = ['run_started', 'run_finished'].map((event) => ({ event, command: 'echo seen' }))
    fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({ id: 'watch', name: 'Watch', version: '1', hooks }))
    const { setEnabled } = await import('../../../src/core/plugins')
    setEnabled(o.workspace.store, 'watch', true)
    o.start(task())
    const log = path.join(o.workspace.store.runsDir(), 'hooks.log')
    await eventually(() => lines(log).join('\n')).toMatch(/\[run_started\][^]*\[run_finished\]/)
  })
})

describe('a crew', () => {
  it('has no more members at work than its limit, also while its leader waits for them', async () => {
    const root = folder('ws')
    const script = `
      if (process.env.COSMO_ROLE === 'lead') {
        cosmo(['spawn', 'coder', 'part one'])
        cosmo(['spawn', 'reviewer', 'part two'])
        for (let reports = 0; reports < 2;) reports += (cosmo(['wait', '--timeout', '60']).match(/kind="done"/g) ?? []).length
        cosmo(['done', 'lead done'])
      } else {
        hold(process.env.COSMO_ROLE)
        cosmo(['done', process.env.COSMO_ROLE + ' done'])
      }`
    const o = await open(root, settings(agent('claude', script)))
    const member = (role: string): Seat => ({ ...Seat.default(), role })
    const crew = { ...Crew.default(), name: 'pair', members: [member('coder'), member('reviewer')], limits: { max_parallel: 1, max_minutes: 10 } }
    crews.upsert(o.workspace.store, crew)
    let most = 0
    const members = () => o.runs().filter((run) => run.parent !== null)
    o.on('run', () => (most = Math.max(most, members().filter((run) => RunState.isBusy(run.state)).length)))
    const id = o.start(task({ crew_id: crew.id }))
    await eventually(() => members().map((run) => run.state).sort()).toEqual(['queued', 'working'])
    const [first, second] = [members().find((run) => run.state === 'working')!, members().find((run) => run.state === 'queued')!]
    release(root, first.role)
    await eventually(() => stateOf(o, second.id)).toBe('working')
    release(root, second.role)
    await eventually(() => stateOf(o, id)).toBe('done')
    expect(most).toBe(1)
  })
})

/** Like Claude: its hook names the transcript, and it writes one when it starts. Then it goes on as `rest` says. */
const claude = (rest: string): string => `
  note('args.txt', JSON.stringify(args))
  const id = args[args.indexOf(args.includes('--resume') ? '--resume' : '--session-id') + 1]
  const transcript = here(id + '.jsonl')
  fs.appendFileSync(transcript, '')
  hook({ hook_event_name: 'SessionStart', source: 'startup', session_id: id, transcript_path: transcript })
  ${rest}`
const starts = (root: string): string[][] => lines(path.join(root, 'args.txt')).map((line) => JSON.parse(line) as string[])

describe('a session', () => {
  it('comes back after a restart, and a message resumes its agent’s conversation', async () => {
    const { o, id, root } = await start(claude(''))
    await eventually(() => stateOf(o, id)).toBe('done')
    await o.shutdown()

    const next = await open(root, settings(agent('claude', claude(''))))
    expect(next.run(id)).toMatchObject({ state: 'done', resumable: true })
    expect(itemsOf(next, id)[0]).toEqual({ type: 'user_message', text: 'test' })
    const session = next.run(id)!.session!
    next.sendToSession(id, 'one more thing')
    await eventually(() => starts(root)).toHaveLength(2)
    await eventually(() => stateOf(next, id)).toBe('done')
    const [first, second] = starts(root)
    expect(first).toEqual(expect.arrayContaining(['--session-id', session]))
    expect(second).toEqual(expect.arrayContaining(['--resume', session]))
    expect(second!.join(' ')).toContain('one more thing')

    // Opening it brings the agent back without a message.
    expect(next.reopen(id)).toBe(true)
    await eventually(() => starts(root)).toHaveLength(3)
    expect(starts(root)[2]).toEqual(expect.arrayContaining(['--resume', session]))
    expect(starts(root)[2]!.join(' ')).not.toContain('one more thing')
  })

  it('that was at work when Cosmo quit goes on with the next start', async () => {
    const script = claude('setInterval(() => {}, 1000)')
    const { o, id, root } = await start(script)
    await eventually(() => runOf(o, id).source[0]).not.toBeNull()
    await o.shutdown()
    const next = await open(root, settings(agent('claude', script)))
    expect(next.run(id)).toMatchObject({ state: 'stopped' })
    workspace_trust.setTrusted(root, true)
    expect(next.resumeInterrupted()).toBe(1)
    await eventually(() => starts(root)).toHaveLength(2)
    expect(starts(root)[1]).toEqual(expect.arrayContaining(['--resume', next.run(id)!.session]))
    expect(RunState.isLive(stateOf(next, id))).toBe(true)
  })
})

describe('an agent that asks something before it starts', () => {
  // Like Claude's question whether the folder is trusted: only then its UI comes, and it takes messages.
  const script = `
    note('args.txt', JSON.stringify(args))
    console.log("Quick safety check: is this a folder you trust?\\n\\n❯ 1. No, exit\\n  2. Yes, I trust this folder\\n\\nEnter to confirm · Esc to cancel")
    let started = false
    typed((line) => {
      if (started) return line && note('typed.txt', line)
      note('menu.txt', line)
      if (line !== 'yes') {
        console.log("\\nFake agent didn't start because this folder isn't trusted.\\nRun it again and choose Yes.")
        process.exit(1)
      }
      started = true
      process.stdout.write('\\x1b[2J\\x1b[H')
      hook({ hook_event_name: 'SessionStart', source: 'startup' })
      console.log('ready')
      process.stdout.write('❯ ')
    })`

  it('gets no message as its answer; once it is up it gets what waits', async () => {
    const root = folder('ws')
    workspace_trust.setTrusted(root, true)
    const global = path.join(process.env.COSMO_HOME_DIR!, '.claude.json')
    fs.writeFileSync(global, '{"numStartups":3}')
    const o = await open(root, settings(agent('claude', script)))
    const id = o.start(plain())
    await eventually(() => o.run(id)).toMatchObject({ starting: true, screen_prompt: true, state: 'waiting' })
    o.sendToSession(id, 'hello there')
    expect(o.chat(id)!.queued).toEqual(['hello there'])
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(lines(path.join(root, 'menu.txt'))).toEqual([])
    // Cosmo's trust in the workspace is noted in the agent's own settings before it starts.
    const known = JSON.parse(fs.readFileSync(global, 'utf8')) as { numStartups: number; projects: Record<string, { hasTrustDialogAccepted: boolean }> }
    expect(known).toMatchObject({ numStartups: 3, projects: { [trust.claudeTrustKey(root)]: { hasTrustDialogAccepted: true } } })

    runOf(o, id).proc.term!.input(Buffer.from('yes\r'))
    await eventually(() => lines(path.join(root, 'typed.txt'))).toEqual(['hello there'])
    expect(o.chat(id)!.queued).toEqual([])
    expect(itemsOf(o, id)).toContainEqual({ type: 'user_message', text: 'hello there' })
  })

  it('and is told no says why it ended; the message is kept for its next start', async () => {
    const o = await open(folder('ws'), settings(agent('claude', script)))
    const { root } = o.workspace
    const id = o.start(plain())
    await eventually(() => o.run(id)!.screen_prompt).toBe(true)
    o.sendToSession(id, 'first try')
    runOf(o, id).proc.term!.input(Buffer.from('no\r'))
    await eventually(() => stateOf(o, id)).toBe('failed')
    expect(itemsOf(o, id).at(-1)).toMatchObject({ type: 'error', text: expect.stringMatching(/isn't trusted\.\s+Run it again and choose Yes/) as string })
    expect(o.chat(id)!.queued).toEqual(['first try'])
    expect(o.run(id)!.resumable).toBe(false)

    // There is no conversation to resume: it starts anew, with the kept message first.
    o.sendToSession(id, 'second try')
    await eventually(() => starts(root)).toHaveLength(2)
    const second = starts(root)[1]!
    expect(second).toContain('--session-id')
    expect(second).not.toContain('--resume')
    const file = /from the user at (.*) and follow it/.exec(second.join(' '))![1]!
    expect(fs.readFileSync(file, 'utf8')).toBe('first try\n\nsecond try')
    expect(o.chat(id)!.queued).toEqual([])
  })
})
