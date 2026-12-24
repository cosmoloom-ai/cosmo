import { folder } from '../util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventually, itemsOf, open, runOf, settings, stateOf } from './bench'
import { agent, useCli } from './programs'
import { workspace_trust } from '../../../src/core/config'
import * as inbox from '../../../src/core/inbox'
import { type Orchestrator, RunSpec, RunState } from '../../../src/core/orchestrator'
import { processAlive } from '../../../src/core/pid'
import * as trust from '../../../src/core/trust'

// Whole runs: a stand-in agent in a real terminal, which talks to Cosmo through the `cosmo` command.
useCli()

const task = (more: Partial<RunSpec> = {}): RunSpec => ({ ...RunSpec.default(), title: 'e2e', prompt: 'test', ...more })
const plain = (): RunSpec => task({ title: 'Claude Code session', prompt: '' })
const start = async (script: string, spec = task()): Promise<{ o: Orchestrator; id: string; root: string }> => {
  const o = await open(folder('ws'), settings(agent('claude', script)))
  return { o, id: o.start(spec), root: o.workspace.root }
}
const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [])

describe('an agent', () => {
  it('asks the user, gets the answer, and tells what came of it', async () => {
    const { o, id } = await start(`console.log(cosmo(['ask', '--wait', 'Pick A or B?'])); cosmo(['send', 'user', 'picked'])`)
    await eventually(() => stateOf(o, id)).toBe('waiting')
    const [question] = inbox.load(o.workspace.store)
    expect(question).toMatchObject({ kind: 'question', run_id: id, body: 'Pick A or B?' })
    o.answer(question!.id, 'A')
    await eventually(() => stateOf(o, id)).toBe('done')
    expect((await o.log(id)).join('\n')).toContain('<cosmo from="user" kind="reply">')
    expect(inbox.load(o.workspace.store)).toContainEqual(expect.objectContaining({ kind: 'report', body: 'picked' }))
    expect(itemsOf(o, id)).toContainEqual(expect.objectContaining({ type: 'ask', state: 'answered', reply: 'A' }))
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

  it('that the user stops keeps what stood in its terminal', async () => {
    const { o, id } = await start(claude("console.log('I counted five letters'); setInterval(() => {}, 1000)"))
    await eventually(() => runOf(o, id).proc.term?.lines().join('\n') ?? '').toContain('five letters')
    o.stop(id)
    await eventually(async () => (await o.log(id)).join('\n')).toContain('I counted five letters')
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
