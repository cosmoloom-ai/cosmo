import { addAgent, type Agent, eventually, itemsOf, open, stateOf } from './bench'
import { program, root } from '../util/sandbox'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orchestrator } from '../../../src/core/orchestrator'
import type { Left } from '../../../src/core/session'

const started: ChildProcess[] = []
afterEach(() => {
  for (const child of started.splice(0)) child.kill()
})

/** Its turn is over, and that goes on without it. */
const leaves = ({ says }: Agent, { helpers = [], commands = [] }: Partial<Left>): void => says({ kind: 'turn_ended', left: { helpers, commands } })
const command = (title: string, pid: number | null = null): Partial<Left> => ({ commands: [{ title, pid }] })

/** One that waits, and one that works for it. */
async function pair(): Promise<{ o: Orchestrator; lead: Agent; helper: Agent }> {
  const o = await open()
  const lead = addAgent(o, { state: 'working' })
  const helper = addAgent(o, { parent: lead.id, title: 'Tests', owes: true, state: 'working' })
  lead.says({ kind: 'turn_ended' })
  await eventually(() => stateOf(o, lead.id)).toBe('waiting_on_agent')
  return { o, lead, helper }
}
const speaks = ({ writes }: Agent, text: string): void => writes({ kind: 'upsert', key: text, item: { type: 'agent_text', text } })
const heardBy = ({ screen }: Agent): string => screen.typed.join('\n')

/** A program as the agent, with one that its tool started: `script`. Returns how to end that. */
async function runs(agent: Agent, script: string): Promise<() => void> {
  const child = program('left', script)
  const file = path.join(root, `left-${agent.id}`)
  const main = program('agent-that-leaves', `
    const child = require('child_process').spawn(process.execPath, [${JSON.stringify(child)}], { detached: true, stdio: 'ignore' })
    child.on('exit', () => {})
    fs.writeFileSync(${JSON.stringify(file)}, String(child.pid))
    process.on('SIGTERM', () => { try { process.kill(child.pid) } catch {} process.exit() })
    setInterval(() => {}, 1000)`)
  const running = spawn(main, { stdio: 'ignore' })
  started.push(running)
  await eventually(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== '').toBe(true)
  agent.screen.process = running.pid!
  agent.run.proc.first_call = 0
  return () => process.kill(Number(fs.readFileSync(file, 'utf8')))
}

describe('what goes on when the turn of an agent in its terminal is over', () => {
  it('is waited for when its own helpers do it, until it begins a turn for that', async () => {
    const o = await open()
    const agent = addAgent(o, { state: 'working' })
    leaves(agent, { helpers: ['Look around'], ...command('npm run dev') })
    await eventually(() => o.run(agent.id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['Look around'] })
    agent.says({ kind: 'turn_started' })
    await eventually(() => o.run(agent.id)).toMatchObject({ state: 'working', waiting_for: [] })
    // A command may be a server: nobody waits for it.
    leaves(agent, command('npm run dev'))
    await eventually(() => stateOf(o, agent.id)).toBe('idle')
  })

  it('ends with the agent\'s own keys for that when the user stops it', async () => {
    const o = await open()
    const agent = addAgent(o, { state: 'working' })
    leaves(agent, { helpers: ['Look around'] })
    await eventually(() => stateOf(o, agent.id)).toBe('waiting_on_agent')
    await o.interrupt(agent.id)
    expect(agent.screen.typed).toEqual(['\x18\x0b', '\x18\x0b'])
  })
})

describe('the answer of an agent that left a command running', () => {
  it.runIf(process.platform !== 'win32')('waits until that is done and the agent said what came of it', async () => {
    const { o, lead, helper } = await pair()
    const end = await runs(helper, 'setInterval(() => {}, 1000)')
    speaks(helper, 'The tests run.')
    leaves(helper, command('npm test'))
    await eventually(() => o.run(helper.id)).toMatchObject({ state: 'waiting_on_agent', waiting_for: ['npm test'] })
    // It was looked at, and runs.
    await eventually(() => o['rules']['left']['looked'] > 0).toBe(true)
    expect(heardBy(lead)).toBe('')
    end()
    helper.says({ kind: 'turn_started' })
    speaks(helper, 'All tests pass.')
    leaves(helper, {})
    await eventually(() => heardBy(lead)).toContain('All tests pass.')
    expect(heardBy(lead)).not.toContain('left this running')
  })

  it.runIf(process.platform !== 'win32')('does not wait for a server, and says that it runs', async () => {
    const { lead, helper } = await pair()
    await runs(helper, `require('http').createServer().listen(0, '127.0.0.1')`)
    speaks(helper, 'The page is up.')
    leaves(helper, command('npm run dev'))
    await eventually(() => heardBy(lead)).toContain('The page is up.\n\nIt left this running: npm run dev')
  })

  it('waits for the process that the agent names, and then a moment for the agent to go on', async () => {
    const { o, lead, helper } = await pair()
    // No process has this number.
    leaves(helper, command('npm test', 2 ** 30))
    await eventually(() => helper.run.proc.gone.size).toBe(1)
    expect(stateOf(o, helper.id)).toBe('waiting_on_agent')
    helper.says({ kind: 'turn_started' })
    speaks(helper, 'All tests pass.')
    leaves(helper, command('npm test', 2 ** 30))
    await eventually(() => heardBy(lead)).toContain('All tests pass.')
    expect(heardBy(lead)).not.toContain('left this running')
  })

  it('does not wait for what nobody can see, nor after the user stopped it', async () => {
    const { o, lead, helper } = await pair()
    speaks(helper, 'It runs on the other machine.')
    leaves(helper, command('make'))
    await eventually(() => stateOf(o, helper.id)).toBe('waiting_on_agent')
    helper.run.proc.state_since -= 6000
    await eventually(() => heardBy(lead)).toContain('It runs on the other machine.')

    const other = addAgent(o, { parent: lead.id, title: 'Build', owes: true, state: 'working' })
    speaks(other, 'The build runs.')
    lead.says({ kind: 'turn_ended' })
    leaves(other, command('make'))
    await eventually(() => stateOf(o, other.id)).toBe('waiting_on_agent')
    await o.interrupt(other.id)
    await eventually(() => heardBy(lead)).toContain('The build runs.')
  })
})

describe('an agent that does not hear by itself that something is done', () => {
  const done = (what: 'helpers' | 'command') => ({ kind: 'left_done', what, text: `The ${what} ended.` }) as const

  it('is told, and gives its answer after that', async () => {
    const { o, lead, helper } = await pair()
    speaks(helper, 'STARTED')
    helper.says({ kind: 'turn_ended' }, done('command'))
    await eventually(() => heardBy(helper)).toBe('<cosmo from="Cosmo" kind="done">\nThe command ended.\n</cosmo>')
    expect(heardBy(lead)).toBe('')
    expect(itemsOf(o, helper.id).at(-1)).toEqual({ type: 'message', from: 'Cosmo', text: 'The command ended.' })
  })

  it('is told of a command only when somebody waits for its answer', async () => {
    const o = await open()
    const agent = addAgent(o, { state: 'working' })
    agent.says({ kind: 'turn_ended' }, done('command'))
    await eventually(() => stateOf(o, agent.id)).toBe('idle')
    agent.says(done('helpers'))
    await eventually(() => heardBy(agent)).toContain('The helpers ended.')
    expect(heardBy(agent)).not.toContain('command')
  })
})
