import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import * as bus from '../../src/core/bus'
import { Store } from '../../src/core/store'
import { cosmo, usePlace } from './run'

const place = usePlace()
const read = (...parts: string[]): string => fs.readFileSync(path.join(place.root, '.cosmo', ...parts), 'utf8')
const ok = async (...args: string[]): Promise<string> => {
  const { code, out, err } = await cosmo(args)
  expect({ code, err }, args.join(' ')).toEqual({ code: 0, err: '' })
  return out
}

describe('messages', () => {
  test('go to the outbox with who sent them', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    await ok('send', '@all', 'the', '--help', 'flag', 'works')
    expect(await ok('ask', 'Which', 'color?')).toBe('Asked the user. Use `cosmo wait` to receive the answer.\n')
    const [posted] = bus.readOutbox(new Store(place.root), 0)
    expect(posted).toHaveLength(2)
    expect(posted).toContainEqual(expect.objectContaining({ kind: 'send', from_run: 'run_1', to: '@all', body: 'the --help flag works' }))
    expect(posted).toContainEqual(expect.objectContaining({ kind: 'ask', to: 'user', body: 'Which color?' }))
  })

  test('need a workspace and a text', async () => {
    expect((await cosmo(['send', 'user', ' '])).err).toBe('cosmo: message is empty\n')
    process.chdir(process.env.COSMO_HOME_DIR!)
    const { code, err } = await cosmo(['send', 'user', 'finished'])
    expect(code).toBe(1)
    expect(err).toContain('not in a Cosmo workspace')
    expect(fs.existsSync(path.join(process.env.COSMO_HOME_DIR!, '.cosmo'))).toBe(false)
  })

  test('a wait ends with the time, and only a session can wait', async () => {
    expect((await cosmo(['wait'])).err).toBe('cosmo: COSMO_RUN_ID is not set\n')
    process.env.COSMO_RUN_ID = 'run_1'
    expect(await ok('wait', '--timeout', '0')).toMatch(/^<cosmo from="cosmo" kind="timeout">No message yet\. Run `cosmo wait` again/)
    expect(await ok('inbox')).toBe('No new messages.\n')
  })
})

describe('waiting for an answer', () => {
  /** Puts a message in the session's mailbox, as Cosmo does. */
  const deliver = (body: string, reply_to: string | null = null): void =>
    bus.deliver(new Store(place.root), 'run_1', { ...bus.Envelope.new_(reply_to ? 'reply' : 'send', 'user', body), reply_to })
  /** The questions asked so far. */
  const questions = (): string[] => bus.readOutbox(new Store(place.root), 0)[0].filter((message) => message.kind === 'ask').map((message) => message.id)

  test('takes the answer to the question alone; other messages stay unread', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    const asking = ok('ask', '--wait', '--timeout', '20', 'Which', 'database?')
    await expect.poll(questions).toHaveLength(1)
    deliver('unrelated')
    deliver('to another question', 'other')
    deliver('Postgres', questions()[0])
    const answer = await asking
    expect(answer).toContain('Postgres')
    expect(answer).not.toContain('unrelated')
    const rest = await ok('inbox')
    expect(rest).toContain('unrelated')
    expect(rest).toContain('to another question')
  })

  test('`cosmo wait` ends with the first message', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    const waiting = ok('wait', '--timeout', '20')
    deliver('hello')
    expect(await waiting).toContain('hello')
    expect(await ok('inbox')).toBe('No new messages.\n')
  })
})

describe('the Claude Code hook', () => {
  const hook = async (event: object | string): Promise<string> => {
    const { code, out } = await cosmo(['hook', 'claude'], { stdin: typeof event === 'string' ? event : JSON.stringify(event) })
    expect(code).toBe(0)
    return out
  }

  test('keeps events for the app and never fails the agent', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    expect(await hook({ hook_event_name: 'Stop', session_id: 's' })).toBe('{}\n')
    expect(await hook('not json')).toBe('{}\n')
    expect(JSON.parse(read('runs', 'run_1.hooks.jsonl'))).toMatchObject({ hook_event_name: 'Stop' })
  })

  test('hands a permission request to Cosmo, and takes it back when nobody answers', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    process.env.COSMO_PERMISSION_HOLD = '1'
    await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' })
    const lines = read('runs', 'run_1.hooks.jsonl').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toMatchObject([{ cosmo_held: true }, { hook_event_name: 'CosmoPermissionReleased', cosmo_request: lines[0]!.cosmo_request }])
  })

  test('says when it took the answer', async () => {
    process.env.COSMO_RUN_ID = 'run_1'
    process.env.COSMO_PERMISSION_HOLD = '20'
    const reply = hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' })
    const lines = (): Record<string, unknown>[] => read('runs', 'run_1.hooks.jsonl').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    const file = path.join(place.root, '.cosmo', 'runs', 'run_1.hooks.jsonl')
    await expect.poll(() => fs.existsSync(file), { timeout: 10_000 }).toBe(true)
    const request = String(lines()[0]!.cosmo_request)
    bus.writeDecision(new Store(place.root), 'run_1', request, false)
    expect(await reply).toContain('"deny"')
    expect(lines()[1]).toMatchObject({ hook_event_name: 'CosmoPermissionTaken', cosmo_request: request })
  })
})

describe('automations', () => {
  const add = (...more: string[]): Promise<string> => ok('automation', 'add', '--name', 'Nightly', '--prompt', 'Check it', '--workspace', place.root, ...more)
  const all = async (): Promise<Record<string, any>[]> => JSON.parse(await ok('automation', 'list', '--json')) as Record<string, any>[]

  test('are added, changed, paused and removed', async () => {
    expect(await add('--trigger', 'daily', '--time', '08:30', '--agent', 'codex')).toMatch(/^Added \S+ "Nightly": .+, next run .+\.\n$/)
    const [made] = await all()
    expect(made).toMatchObject({ name: 'Nightly', prompt: 'Check it', agent: 'codex', enabled: true, last_run: null })
    expect(made!.schedule).toContain('FREQ=DAILY')
    const id = made!.id as string
    expect(await ok('automation', 'edit', id, '--trigger', 'weekly', '--day', 'fri', '--new-worktree', '--extra-agent-args=-m gpt-5')).toContain('Updated')
    expect((await all())[0]).toMatchObject({ workspace_mode: 'new_per_run', extra_args: '-m gpt-5', name: 'Nightly' })
    expect((await all())[0]!.schedule).toMatch(/FREQ=WEEKLY.*FR/)
    expect(await ok('automation', 'disable', '--id', id)).toBe(`Paused ${id}.\n`)
    expect(await ok('automation', 'show', id)).toContain('state:     paused')
    expect(await ok('automation', 'runs', id)).toBe('No runs yet.\n')
    expect(await ok('automation', 'rm', id)).toBe(`Removed ${id} "Nightly" and its run history.\n`)
    expect(await ok('automations')).toBe('No automations. Add one with `cosmo automation add`.\n')
  })

  test('refuse what cannot run', async () => {
    const problem = async (...more: string[]): Promise<string> => (await cosmo(['automation', 'add', '--name', 'N', '--prompt', 'P', ...more])).err
    expect(await problem('--trigger', 'sometimes')).toContain('invalid trigger')
    expect(await problem('--trigger', 'daily', '--agent', 'codex', '--extra-agent-args=--yolo')).toContain('--yolo')
    expect(await problem('--trigger', 'daily', '--time', '25:00')).toContain('--time 25:00: use HH:MM')
    expect(await problem('--time', '08:00')).toContain('go with --trigger')
    expect(await problem('--agent', 'nobody')).toContain('unknown agent `nobody`')
    expect((await cosmo(['automation', 'show', 'nope'])).err).toContain('no automation `nope`')
  })
})

test('tells an agent how to make a diagram, a screen and a contract', async () => {
  expect(await ok('guide', 'diagram')).toContain('- data: erd, ')
  expect(await ok('guide', 'diagram', 'erd')).toContain('- types of nodes: entity')
  expect(await ok('guide', 'screen')).toContain('<title>')
  expect(await ok('guide', 'contract')).toContain('OpenAPI')
  expect((await cosmo(['guide', 'song'])).code).not.toBe(0)
  expect((await cosmo(['guide', 'diagram', 'poem'])).err).toContain('no kind of diagram `poem`')
})

describe('settings', () => {
  test('are checked, with every problem in the answer', async () => {
    expect(await ok('config', 'path')).toBe(`${place.config}\n`)
    expect(await ok('config', 'check')).toBe('No problems found.\n')
    fs.writeFileSync(path.join(place.config, 'config.json'), '{"theme": 5}')
    fs.writeFileSync(path.join(place.config, 'live-runs.json'), '{')
    const { code, out, err } = await cosmo(['config', 'check'])
    expect(code).toBe(1)
    expect(out.match(/^warning: /gm)).toHaveLength(2)
    expect(err).toBe('cosmo: 2 problems\n')
    fs.rmSync(path.join(place.config, 'live-runs.json'))
    expect((await cosmo(['config', 'check'])).err).toBe('cosmo: 1 problem\n')
    fs.writeFileSync(path.join(place.config, 'live-runs.json'), '{')
    expect(JSON.parse(await ok('config', 'check', '--json'))).toMatchObject({ warnings: [expect.any(String), expect.any(String)] })
  })

  test('shortcuts go back to the defaults, the old file is kept', async () => {
    expect(await ok('keys', 'reset')).toBe('No custom shortcuts.\n')
    const file = (await ok('keys', 'path')).trim()
    const mine = '{"keybindings": {"palette.open": "ctrl+j"}, "commands": []}'
    fs.writeFileSync(file, mine)
    expect(await ok('keys', 'reset')).toBe(`Shortcuts reset; the old file is ${file}.bak\n`)
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(mine)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ version: 1, commands: [] })
  })
})
