import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { patience } from '../../src/cmd/app'
import { cosmo, usePlace } from './run'
import { refuse, useApp } from './stand_in'

const place = usePlace()
const app = useApp(place)

/** The words of a line; double quotes keep spaces. */
const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)

/** What a command asks the app. */
const ASKED: [line: string, method: string, params: unknown][] = [
  ['terminal read ws1.term1 --limit 20', 'terminal.read', { id: 'ws1.term1', limit: 20 }],
  ['terminal send ws1.term1 git commit --amend --enter', 'terminal.send', { id: 'ws1.term1', text: 'git commit --amend', enter: true }],
  ['terminal rename ws1.term1 --clear', 'terminal.rename', { id: 'ws1.term1', name: '' }],
  ['terminal split ws1.term1', 'terminal.split', { id: 'ws1.term1', direction: 'right' }],
  ['workspace create --label Shop --focus', 'workspace.create', { cwd: expect.stringMatching(/ws$/), name: 'Shop', focus: true }],
  ['workspace focus ws2', 'workspace.focus', { workspace: 'ws2' }],
  [
    'workspace annotate ws1 --source ci --token build=ok --clear-token old --ttl-ms 5000',
    'workspace.annotate',
    { workspace: 'ws1', source: 'ci', tokens: { build: 'ok', old: null }, seq: null, ttl_ms: 5000 }
  ],
  ['tab list --workspace ws1', 'tab.list', { workspace: 'ws1' }],
  ['tab rename ws1.tab1 "two words"', 'tab.rename', { tab: 'ws1.tab1', name: 'two words' }],
  ['pane split --direction down --ratio 0.4', 'pane.split', { terminal: null, direction: 'down', ratio: 0.4, cwd: null, focus: false }],
  ['pane swap ws1.term1 --with ws1.term2', 'pane.swap', { terminal: 'ws1.term1', with: 'ws1.term2' }],
  ['pane focus ws1.term1 --direction left', 'pane.focus', { terminal: 'ws1.term1', direction: 'left' }],
  ['pane run ws1.term1 npm test -- --watch', 'pane.input', { terminal: 'ws1.term1', text: 'npm test -- --watch', keys: ['enter'] }],
  ['pane send-keys ws1.term1 ctrl+c enter', 'pane.input', { terminal: 'ws1.term1', keys: ['ctrl+c', 'enter'] }],
  [
    'pane wait-output ws1.term1 --match ready --timeout 500',
    'pane.wait',
    { terminal: 'ws1.term1', source: null, lines: null, timeout_ms: 500, text: 'ready' }
  ],
  [
    'agent start fix --kind codex --pane ws1.term1 --prompt "Fix it" -- --model o',
    'agent.start',
    { name: 'fix', kind: 'codex', terminal: 'ws1.term1', cwd: null, prompt: 'Fix it', team: null, args: ['--model', 'o'], timeout_ms: null }
  ],
  ['agent rename fix better', 'agent.rename', { agent: 'fix', name: 'better' }],
  [
    'agent prompt fix explain --help --wait --until idle --timeout 900',
    'agent.prompt',
    { agent: 'fix', text: 'explain --help', wait: { until: ['idle'], timeout_ms: 900 } }
  ],
  ['layout export --tab ws1.tab1', 'layout.get', { tab: 'ws1.tab1', terminal: null }],
  ['layout set-ratio ws1.tab1 --path 0.1 --ratio 0.3', 'layout.ratio', { tab: 'ws1.tab1', split: [0], divider: 1, ratio: 0.3 }],
  ['app do file.open --path a.ts --line 3 --focus true --name=x=y', 'file.open', { path: 'a.ts', line: 3, focus: true, name: 'x=y' }],
  ['app do x.y {"a":[1]}', 'x.y', { a: [1] }],
  ['notification show Build finished --sound done', 'notification.show', { title: 'Build finished', body: null, sound: 'done' }],
  ['window title', 'window.title', { title: null }],
  ['emulator swipe 0.1 0.2 0.3 0.4 --duration 300', 'emulator.swipe', expect.objectContaining({ x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.4, duration: 300 })],
  ['computer click --app notepad --x -5 --y 20', 'computer.click', expect.objectContaining({ app: 'notepad', x: -5, y: 20 })]
]

describe('with the app open', () => {
  test('the agent of a session hands work to others, and reads what came of it', async () => {
    const task = { id: 'r-2', state: 'working', agent: 'codex', title: 'Write the tests', model: 'default', folder: place.root, branch: null }
    app.answers = { 'task.start': { ...task, answer: null }, 'task.list': { tasks: [task] }, 'task.read': { ...task, state: 'idle', answer: 'All pass.' } }
    expect((await cosmo(['task', 'list'])).err).toContain('COSMO_RUN_ID is not set')
    process.env.COSMO_RUN_ID = 'r-1'
    expect((await cosmo(words('task start --to backend --agent codex --effort low --title "Tests" --worktree --after r-1,r-3 Write the --all tests'))).out).toBe(
      'r-2  working  codex  Write the tests\nIts answer comes to you by itself: end your turn, or use `cosmo wait`.\n'
    )
    expect((await cosmo(['task', 'list'])).out).toBe('r-2  working  codex  Write the tests\n')
    expect((await cosmo(['tasks', 'read', 'r-2'])).out).toBe('r-2  idle  codex  Write the tests\n\nAll pass.\n')
    expect(JSON.parse((await cosmo(['task', 'read', 'r-2', '--json'])).out)).toMatchObject({ id: 'r-2', answer: 'All pass.' })
    await cosmo(words('task send r-2 in euros'))
    await cosmo(words('task stop r-2'))
    const from = 'r-1'
    expect(app.calls.filter(([method]) => method !== 'task.read' && method !== 'task.list')).toEqual([
      ['task.start', { from, task: 'Write the --all tests', title: 'Tests', to: 'backend', agent: 'codex', model: null, effort: 'low', worktree: true, after: ['r-1', 'r-3'] }],
      ['task.send', { from, id: 'r-2', message: 'in euros' }],
      ['task.stop', { from, id: 'r-2' }]
    ])
  })

  test.each(ASKED)('cosmo %s', async (line, method, params) => {
    const args = line.startsWith('app do x.y') ? ['app', 'do', 'x.y', '{"a":[1]}'] : words(line)
    app.answers['terminal.read'] = { lines: [] }
    const answer = await cosmo(args)
    expect(answer).toMatchObject({ code: 0, err: '' })
    expect(app.calls).toEqual([[method, params]])
  })

  test('scripts get one JSON line, an error too', async () => {
    app.answers['pane.list'] = [{ terminal: 'ws1.term1' }]
    expect((await cosmo(['pane'])).out).toBe('{"id":"cli:pane.list","result":[{"terminal":"ws1.term1"}]}\n')
    app.answers['pane.get'] = refuse('not_found', 'no terminal x')
    const { code, out, err } = await cosmo(['pane', 'get', 'x'])
    expect({ code, out }).toEqual({ code: 1, out: '' })
    expect(JSON.parse(err)).toEqual({ id: 'cli:pane.get', error: { code: 'not_found', message: 'no terminal x' } })
  })

  test('people get words, or JSON when they ask', async () => {
    const terminal = { id: 'ws1.term1', name: 'zsh', cwd: '/w', running: true, quiet_ms: 5 }
    app.answers['terminal.list'] = [terminal]
    expect((await cosmo(['terminal', 'list'])).out).toBe('ws1.term1  zsh  running  /w\n')
    expect(JSON.parse((await cosmo(['terminal', 'list', '--json'])).out)).toEqual([terminal])
    app.answers['terminal.show'] = refuse('not_found', 'no terminal x')
    expect(await cosmo(['terminal', 'show', 'x'])).toEqual({ code: 1, out: '', err: 'cosmo: no terminal x (not_found)\n' })
    expect(JSON.parse((await cosmo(['--json', 'terminal', 'show', 'x'])).err)).toEqual({ error: { code: 'failed', message: 'no terminal x (not_found)' } })
  })

  test('--json after -- belongs to the text', async () => {
    expect((await cosmo(['pane', 'run', 'ws1.term1', 'npm', 'test', '--', '--json'])).code).toBe(0)
    expect(app.calls[0]![1]).toMatchObject({ text: 'npm test -- --json' })
  })

  test('an error of the app that says "unknown" is no usage error', async () => {
    app.answers['agent.get'] = refuse('agent_not_found', 'unknown agent x')
    expect((await cosmo(['agent', 'get', 'x'])).code).toBe(1)
  })

  test('the terminal a command runs in is the one meant without a name', async () => {
    process.env.COSMO_PANE_ID = 'ws1.term7'
    await cosmo(['pane', 'split', '--current'])
    await cosmo(['report-agent', '--source', 'pi', '--agent', 'pi', '--state', 'working', '--seq', '4'])
    expect(app.calls.map(([, params]) => params)).toMatchObject([
      { terminal: 'ws1.term7', caller: 'ws1.term7' },
      { terminal: 'ws1.term7', source: 'pi', agent: 'pi', state: 'working', seq: 4 }
    ])
  })
})

describe('folders and files on the command line', () => {
  test('may be relative or start with ~, in a flag too', async () => {
    fs.mkdirSync('sub')
    fs.mkdirSync(path.join(process.env.COSMO_HOME_DIR!, 'shop'))
    await cosmo(['terminal', 'create', '--cwd', 'sub'])
    await cosmo(['pane', 'split', '--cwd=~/shop'])
    await cosmo(['tab', 'create', '--cwd', '~'])
    await cosmo(['file', 'open', '~/notes.md'])
    expect(app.calls.map(([, params]) => params)).toMatchObject([
      { cwd: path.join(place.root, 'sub') },
      { cwd: path.join(process.env.COSMO_HOME_DIR!, 'shop') },
      { cwd: process.env.COSMO_HOME_DIR },
      { path: path.join(process.env.COSMO_HOME_DIR!, 'notes.md') }
    ])
  })

  test('one that is no folder is reported, and the app is not asked', async () => {
    fs.writeFileSync('file.txt', '')
    const lines = ['repo add', 'terminal create --cwd', 'workspace create --cwd', 'agent start codex --cwd', 'sparse show --worktree', 'worktree current --worktree']
    for (const line of lines) {
      const answer = await cosmo([...line.split(' '), 'file.txt'])
      expect(answer, line).toEqual({ code: 1, out: '', err: `cosmo: ${path.join(place.root, 'file.txt')} is not a folder\n` })
    }
    expect(app.calls).toEqual([])
  })
})

test('a wait lasts an hour at most, as in the app, whatever is asked', () => {
  expect([patience(5000), patience(null), patience(10 ** 12)]).toEqual([15_000, 3_610_000, 3_610_000])
})

describe('waiting for a terminal', () => {
  test('until it is quiet', async () => {
    let quiet = 0
    app.answers['terminal.show'] = () => ({ id: 't', running: true, quiet_ms: (quiet += 30) })
    expect((await cosmo(['terminal', 'wait', 't', '--quiet-ms', '50'])).code).toBe(0)
    expect(app.calls.length).toBe(2)
  })

  test('until its program ended or it was closed, but not on any other error', async () => {
    app.answers['terminal.show'] = refuse('not_found', 'gone')
    expect((await cosmo(['terminal', 'wait', 't', '--for', 'exit'])).code).toBe(0)
    app.answers['terminal.show'] = refuse('failed', 'broken')
    expect((await cosmo(['terminal', 'wait', 't', '--for', 'exit'])).code).toBe(1)
  })

  test('for no longer than asked', async () => {
    app.answers['terminal.show'] = { id: 't', running: true, quiet_ms: 0 }
    expect(await cosmo(['terminal', 'wait', 't', '--timeout-ms', '60'])).toMatchObject({ code: 1, err: 'cosmo: timed out\n' })
  })
})

test('events come one line each until --count is reached', async () => {
  const running = cosmo(['events', 'subscribe', 'terminal.opened', '--count', '2'])
  await expect.poll(() => app.server.hasSubscribers()).toBe(true)
  for (const terminal of ['a', 'b', 'c']) app.server.emit({ event: 'terminal.opened', terminal })
  const { code, out } = await running
  expect(code).toBe(0)
  const lines = out.trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, any>)
  expect(lines.length).toBe(3)
  expect(JSON.stringify(lines[2])).toContain('"b"')
})

test('without the app the answer says so', async () => {
  app.server.close()
  expect(await cosmo(['terminal', 'list'])).toEqual({ code: 1, out: '', err: 'cosmo: Cosmo is not running (open the app first)\n' })
  expect(JSON.parse((await cosmo(['tab', 'list'])).err)).toMatchObject({ id: 'cli:tab.list', error: { code: 'not_running' } })
})

test('api schema and app commands need no app', async () => {
  app.server.close()
  const { out } = await cosmo(['app', 'commands'])
  expect((JSON.parse(out) as { name: string }[]).map((m) => m.name)).toContain('terminal.list')
  const file = path.join(place.root, 'schema.json')
  expect((await cosmo(['api', 'schema', '--json', '--output', file])).code).toBe(0)
})
