import { addAgent, eventually, open, sessionsOf, settings, settle, stateOf, withTranscript, type Agent } from './bench'
import { program } from '../util/sandbox'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as inbox from '../../../src/core/inbox'
import type { Orchestrator } from '../../../src/core/orchestrator'
import { programName, workOf } from '../../../src/core/orchestrator/background'
import { ProcessTable, type Process } from '../../../src/core/process_table'
import type { Program } from '../../../src/core/orchestrator/run'

const HOUR = 3_600_000
const START = 1_700_000_000_000

const process_ = (pid: number, ppid: number, pgid: number, name: string, after = 60): Process => ({
  pid, ppid, pgid, tpgid: 0, name, started: START + after * 1000, cpu: 0, memory: 1
})
const agentAt = (pid: number, first_call: number | null = null) => ({ program: { pid: () => pid } as Program, first_call })
const names = (...found: Process[]): string[] => found.map((one) => one.name)

describe('what an agent left running', () => {
  const claude = process_(10, 1, 10, 'claude', 0)

  it('is what its tools started, by the program inside the shells', () => {
    const table = new ProcessTable([
      process_(1, 0, 1, 'launchd', -1e6),
      claude,
      // Its own helpers: from its start, or in its own group.
      process_(11, 10, 10, 'node', 2),
      process_(12, 10, 12, 'sh', 3),
      process_(13, 10, 10, 'caffeinate'),
      // It ended, and the agent has not asked how.
      { ...process_(14, 10, 14, 'make'), memory: 0 },
      // Two commands.
      process_(20, 10, 20, 'zsh'),
      process_(21, 20, 20, 'node'),
      process_(22, 21, 22, 'esbuild'),
      process_(30, 10, 30, 'bash'),
      // Somebody else's.
      process_(40, 1, 40, 'postgres')
    ])
    expect(names(...workOf(table, agentAt(10)))).toEqual(['node', 'bash'])
    expect(workOf(table, agentAt(99))).toEqual([])
  })

  it('counts from the first tool, however soon that came', () => {
    const table = new ProcessTable([claude, process_(12, 10, 12, 'mcp', 1), process_(20, 10, 20, 'vite', 6)])
    expect(workOf(table, agentAt(10))).toEqual([])
    expect(names(...workOf(table, agentAt(10, START + 7000)))).toEqual(['vite'])
  })

  it('is not what an agent runs its commands in, but what still runs in there', () => {
    const agent = process_(10, 1, 10, 'opencode', 0)
    const holder = process_(20, 10, 20, 'opencode-pty')
    expect(workOf(new ProcessTable([agent, holder]), agentAt(10))).toEqual([])
    expect(names(...workOf(new ProcessTable([agent, holder, process_(21, 20, 21, 'zsh'), process_(22, 21, 21, 'vite')]), agentAt(10)))).toEqual(['vite'])
  })

  it('is known by age alone where there are no process groups', () => {
    const table = new ProcessTable([{ ...claude, pgid: 0 }, process_(11, 10, 0, 'node', 1), process_(20, 10, 0, 'cmd.exe'), process_(21, 20, 0, 'node.exe')])
    expect(names(...workOf(table, agentAt(10)))).toEqual(['node.exe'])
  })

  it.each([
    ['node', '/usr/local/bin/node /w/node_modules/vite/bin/vite.js --port 3000', 'vite'],
    ['node', 'node --watch server.js', 'server.js'],
    ['node', 'npm run dev', 'npm'],
    ['Python', '/usr/bin/python3 -m http.server 8000', 'http.server'],
    ['node', "node -e setInterval(()=>{},1000)", 'node'],
    ['node', '/usr/local/node/bin/node serve.mjs', 'serve.mjs'],
    ['node.exe', '"C:\\Program Files\\nodejs\\node.exe" D:\\w\\watch.js', 'watch.js'],
    ['postgres', '/opt/my tools/postgres -D data', 'postgres'],
    ['node.exe', 'C:\\Program Files\\nodejs\\node.exe', 'node'],
    ['esbuild', '', 'esbuild']
  ])('%s of "%s" is called %s', (name, line, called) => {
    expect(programName(name, line)).toBe(called)
  })
})

describe('an agent at rest', () => {
  const started: ChildProcess[] = []
  afterEach(() => {
    for (const child of started.splice(0)) child.kill()
  })

  /** A program with a server of its own behind it, as an agent that ran one with a tool. */
  async function withServer(agent: Agent): Promise<() => Promise<void>> {
    const server = program('server.js', 'setInterval(() => {}, 1000)')
    const file = path.join(path.dirname(server), 'pid')
    const main = program('agent-with-server', `
      const child = require('child_process').spawn(process.execPath, [${JSON.stringify(server)}], { detached: true, stdio: 'ignore' })
      fs.writeFileSync(${JSON.stringify(file)}, String(child.pid))
      process.on('SIGTERM', () => { try { process.kill(child.pid) } catch {} process.exit() })
      setInterval(() => {}, 1000)`)
    fs.rmSync(file, { force: true })
    const child = spawn(main, { stdio: 'ignore' })
    started.push(child)
    await eventually(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== '').toBe(true)
    agent.screen.process = child.pid!
    agent.run.proc.first_call = 0
    return async () => {
      const pid = Number(fs.readFileSync(file, 'utf8'))
      process.kill(pid)
      await eventually(() => {
        try {
          return process.kill(pid, 0)
        } catch {
          return false
        }
      }).toBe(false)
    }
  }

  const later = ({ run }: Agent, ms: number): void => {
    run.proc.state_since -= ms
    if (run.proc.background_at !== null) run.proc.background_at -= ms
  }

  it.runIf(process.platform !== 'win32')('says what still runs, and does not sleep before that is over', async () => {
    const o = await open(undefined, { ...settings(), hibernate_after_mins: 30 })
    const agent = addAgent(o)
    withTranscript(agent.run)
    const end = await withServer(agent)
    later(agent, 5000)
    o.tick()
    await eventually(() => o.run(agent.id)!.background).toEqual(['server'])
    later(agent, HOUR)
    o.tick()
    o.tick()
    await settle()
    expect(stateOf(o, agent.id)).toBe('idle')
    await end()
    await eventually(() => {
      later(agent, 60_000)
      o.tick()
      return stateOf(o, agent.id)
    }).toBe('stopped')
    expect(o.run(agent.id)).toMatchObject({ hibernated: true, background: [] })
  })

  it.runIf(process.platform !== 'win32')('is looked at once more right before it sleeps', async () => {
    const o = await open(undefined, { ...settings(), hibernate_after_mins: 30 })
    const agent = addAgent(o)
    withTranscript(agent.run)
    agent.run.proc.background_at = performance.now()
    await withServer(agent)
    agent.run.proc.state_since -= HOUR
    agent.run.proc.background_at = performance.now()
    o.tick()
    await eventually(() => o.run(agent.id)!.background).toEqual(['server'])
    expect(stateOf(o, agent.id)).toBe('idle')
  })

  const runsFor = (o: Orchestrator, { run }: Agent, ms: number): void => {
    run.info.background = ['vite']
    run.proc.background_at = performance.now()
    run.proc.state_since -= ms
    o.tick()
  }
  const asked = (o: Orchestrator): inbox.InboxItem[] => inbox.load(o.workspace.store)

  it('for six hours with nothing else asks once whether that may stop, and does what the user says', async () => {
    const o = await open(undefined, { ...settings(), hibernate_after_mins: 30 })
    const [stops, stays] = [addAgent(o), addAgent(o)]
    withTranscript(stops.run)
    for (const agent of [stops, stays]) runsFor(o, agent, 5.9 * HOUR)
    expect(asked(o)).toEqual([])
    for (const agent of [stops, stays]) runsFor(o, agent, 0.2 * HOUR)
    o.tick()
    const items = asked(o)
    expect(items).toHaveLength(2)
    expect(items[0]!.body).toContain('vite')
    const answer = ({ id }: Agent, reply: string): void => o.answer(items.find((item) => item.run_id === id)!.id, reply)
    answer(stops, 'Stop it')
    answer(stays, 'Leave it running')
    expect(o.run(stops.id)).toMatchObject({ state: 'stopped', hibernated: true })
    expect(stateOf(o, stays.id)).toBe('idle')
    await settle()
    // The question was Cosmo's: the agent hears nothing of it.
    expect(stays.screen.typed).toEqual([])
    expect(asked(o).map((item) => item.state)).toEqual(['answered', 'answered'])
  })

  it('forgets it with the next turn', async () => {
    const o = await open()
    const agent = addAgent(o)
    agent.run.info.background = ['vite']
    agent.says({ kind: 'turn_started' })
    agent.screen.show('working')
    await eventually(() => stateOf(o, agent.id)).toBe('working')
    expect(o.run(agent.id)!.background).toEqual([])
    expect(sessionsOf(o).need(agent.id).proc.asked_at_rest).toBeNull()
  })
})

it('one agent is put to sleep by hand, but not one that could not go on', async () => {
  const o = await open()
  const agent = addAgent(o)
  expect(o.sleep(agent.id)).toBe(false)
  expect(stateOf(o, agent.id)).not.toBe('stopped')
  withTranscript(agent.run)
  expect(o.sleep(agent.id)).toBe(true)
  await eventually(() => stateOf(o, agent.id)).toBe('stopped')
  expect(o.run(agent.id)).toMatchObject({ hibernated: true })
  // It sleeps already.
  expect(o.sleep(agent.id)).toBe(false)
})
