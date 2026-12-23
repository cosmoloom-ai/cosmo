import { connectedScript } from '../core/orchestrator/connected_agent'
import { agent, useCli } from '../core/orchestrator/programs'
import { git, repo } from '../core/util/repo'
import { bin, program } from '../core/util/sandbox'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import type { Mission } from '../../src/core/missions'
import { writeJson } from '../../src/core/store'
import { cosmo } from './run'

// Whole missions without the app: a stand-in agent in real terminals and worktrees.
useCli()

const PLAN = { steps: [{ id: 'one', title: 'First part', brief: 'Write one.txt', owns: ['one.txt'], checks: ['test -f one.txt'] }, { id: 'two', title: 'Second part', brief: 'Write two.txt', owns: ['two.txt'], needs: ['one'] }] }

/** Plans when it is told to plan, and goes on with the first part. Writes the file its brief names; the first one only when it is sent back. */
const HANDS = `
const told = args.map((arg) => /\\S+\\.prompt\\.md/.exec(arg)?.[0]).find(Boolean)
const brief = told ? fs.readFileSync(told, 'utf8') : ''
const plan = /cosmo mission plan (\\S+)/.exec(brief)
if (plan) cosmo(['mission', 'plan', plan[1], '--file', '-'], ${JSON.stringify(JSON.stringify(PLAN))})
let file = /Write (\\w+\\.txt)/.exec(brief)?.[1]
const make = () => { if (file) fs.writeFileSync(here(file), 'made') }
if (file !== 'one.txt') make()
const done = (words) => {
  cosmo(['done', words])
  hook({ hook_event_name: 'Stop', session_id: 's-1' })
  process.stdout.write('❯ ')
}
done('did it')
typed((line) => {
  file = /Write (\\w+\\.txt)/.exec(line)?.[1] ?? file
  if (line.includes('a clear no is better')) done('did it')
  if (!line.includes('Nothing is changed')) return
  make()
  done('now it is there')
})
setInterval(() => {}, 1000)
`

/** The same for one that is told in messages: its first part, too, needs a second one. */
const SPEAKING_HANDS = `(words) => {
  const cosmo = (args, input = '') => require('child_process').spawnSync('cosmo', args, { input, encoding: 'utf8', shell: process.platform === 'win32' })
  const plan = /cosmo mission plan (\\S+)/.exec(words)
  if (plan) cosmo(['mission', 'plan', plan[1], '--file', '-'], ${JSON.stringify(JSON.stringify(PLAN))})
  const file = /Write (\\w+\\.txt)/.exec(words)?.[1]
  if (file !== 'one.txt' && !plan) fs.writeFileSync(file ?? 'one.txt', 'made')
  cosmo(['done', 'did it'])
  return 'did it'
}`

describe('cosmo mission run', { timeout: 20_000 }, () => {
  const before = { cwd: process.cwd(), path: process.env.PATH }
  let root = ''
  beforeEach(() => {
    agent('claude', HANDS)
    process.env.PATH = `${bin}${path.delimiter}${before.path}`
    root = repo()
    fs.mkdirSync(path.join(root, '.cosmo'), { recursive: true })
    workspace_trust.setTrusted(root, false)
    process.chdir(root)
    connect(false)
  })
  afterEach(() => {
    process.chdir(before.cwd)
    process.env.PATH = before.path
  })
  /** Whether Cosmo is connected to its agent, or runs it in its terminal. */
  const connect = (on: boolean): void => writeJson(path.join(process.env.COSMO_CONFIG_DIR!, 'config.json'), { providers: [{ kind: 'claude_code', in_terminal: !on }] })
  /** The command as it is installed: beside its packages and the files that ship with Cosmo. */
  const installed = (): string => {
    const cli = process.env.COSMO_CLI_DIR!
    for (const name of ['node_modules', 'resources']) if (!fs.existsSync(path.join(cli, name))) fs.symlinkSync(path.join(before.cwd, name), path.join(cli, name), 'junction')
    return path.join(cli, 'cosmo')
  }
  const make = async (...more: string[]): Promise<string> => (JSON.parse((await cosmo(['--json', 'mission', 'new', 'Two files', ...more])).out) as Mission).id

  it('has the plan made, starts it when told to, and ends with the mission', async () => {
    const id = await make('--review', 'none')
    const refused = await cosmo(['mission', 'run', id, '--yes', '--unattended'])
    expect([refused.code, refused.err]).toEqual([1, expect.stringContaining('--trust')])

    const { code, out, err } = await cosmo(['mission', 'run', id, '--yes', '--unattended', '--trust'])
    expect(code, err).toBe(0)
    expect(err).toContain('writes the plan')
    expect(err).toMatch(/First part: an agent works on it[^]*First part: back to its agent: Nothing is changed[^]*First part: done[^]*Second part: done/)
    expect(out).toMatch(/^Two files is done: 2 steps in the branch \S+, \d+ tokens?\.\n$/)
    const { branch } = JSON.parse((await cosmo(['--json', 'mission', 'show', id])).out) as Mission
    expect(git(root, 'show', `${branch}:two.txt`)).toBe('made')
    expect((await cosmo(['mission', 'run', id])).err).toContain('this mission is done')
  })

  it('does the same with an agent that it is connected to', async () => {
    connect(true)
    program('claude', connectedScript('', SPEAKING_HANDS))
    const id = await make('--review', 'none')
    const { code, out, err } = await cosmo(['mission', 'run', id, '--yes', '--unattended', '--trust'])
    expect(code, err).toBe(0)
    expect(err).toMatch(/First part: back to its agent: Nothing is changed[^]*First part: done[^]*Second part: done/)
    expect(out).toContain('Two files is done: 2 steps')
    const { branch } = JSON.parse((await cosmo(['--json', 'mission', 'show', id])).out) as Mission
    expect(git(root, 'show', `${branch}:one.txt`)).toBe('made')
  })

  it('ends with a code of its own when only the user can go on, and goes on from there', async () => {
    const id = await make()
    const waits = await cosmo(['mission', 'run', id, '--unattended', '--trust'])
    expect([waits.code, waits.err]).toEqual([3, expect.stringContaining(`cosmo mission start ${id}`)])
    await cosmo(['mission', 'start', id])
    const asks = await cosmo(['mission', 'run', id, '--unattended'])
    expect([asks.code, asks.err]).toEqual([3, expect.stringContaining(`cosmo mission accept ${id} one`)])
    await cosmo(['mission', 'accept', id, 'one'])
    const second = await cosmo(['mission', 'run', id, '--unattended'])
    expect([second.code, second.err]).toEqual([3, expect.stringContaining(`cosmo mission accept ${id} two`)])
  })

  it('takes its agents with it when it is interrupted, and leaves the mission to go on with', async () => {
    agent('claude', `${HANDS.replace('const told', `fs.appendFileSync(${JSON.stringify(path.join(root, '../pids'))}, process.pid + '\\n')\nif (!args.some((arg) => arg.includes('.prompt.md'))) process.exit()\nconst told`)}`)
    const id = await make()
    const child = spawn(installed(), ['mission', 'run', id, '--yes', '--trust'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    // Its agents go with it, so it is asked to end, also when this test goes wrong before that.
    onTestFinished(() => void child.kill('SIGTERM'))
    let err = ''
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
    const ended = new Promise<number | null>((done) => child.on('exit', done))
    await expect.poll(() => err, { timeout: 15_000 }).toContain(`cosmo mission accept ${id} one`)
    const pids = fs.readFileSync(path.join(root, '../pids'), 'utf8').trim().split('\n').map(Number)
    expect(pids.length).toBeGreaterThan(0)
    child.kill('SIGINT')
    expect(await ended).toBe(130)
    const alive = (pid: number): boolean => { try { return process.kill(pid, 0) } catch { return false } }
    await expect.poll(() => pids.filter(alive)).toEqual([])
    expect((JSON.parse((await cosmo(['--json', 'mission', 'show', id])).out) as Mission).state).toBe('running')
  })

  it('goes on without its terminal, and hears the answers given elsewhere', async () => {
    const id = await make()
    const { stdout } = await promisify(execFile)(installed(), ['--json', 'mission', 'run', id, '--yes', '--trust', '--detach'], { cwd: root })
    const { pid, log } = JSON.parse(stdout) as { pid: number; log: string }
    onTestFinished(() => { try { process.kill(pid, 'SIGTERM') } catch { /* it has ended */ } })
    await expect.poll(() => fs.readFileSync(log, 'utf8'), { timeout: 15_000 }).toContain(`cosmo mission accept ${id} one`)
    // Two do not work on one project.
    expect((await cosmo(['mission', 'run', id])).err).toContain(`open in another Cosmo (process ${pid})`)
    await cosmo(['mission', 'accept', id, 'one'])
    await expect.poll(() => fs.readFileSync(log, 'utf8'), { timeout: 15_000 }).toContain(`cosmo mission accept ${id} two`)
    await cosmo(['mission', 'accept', id, 'two'])
    await expect.poll(() => fs.readFileSync(log, 'utf8'), { timeout: 15_000 }).toContain('Two files is done')
  })
})
