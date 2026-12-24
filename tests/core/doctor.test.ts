import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import { type Check, cosmoCli, run, worst } from '../../src/core/doctor'
import { toolRequirements } from '../../src/core/doctor/tools'

let root: string
let bin: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-doctor-'))
  bin = path.join(root, 'bin')
  fs.mkdirSync(path.join(root, 'work'))
  fs.mkdirSync(bin)
  // Only the programs a test makes: never the user's agents, sign-ins or network.
  vi.stubEnv('PATH', bin)
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const work = (): string => path.join(root, 'work')
const put = (...files: string[]): void => files.forEach((file) => fs.writeFileSync(path.join(work(), file), ''))
const needed = (): string[] => toolRequirements(work()).map(({ command }) => command)
const program = (name: string, script: string): void => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })

it('repository files imply their tools', () => {
  const python = process.platform === 'win32' ? 'python' : 'python3'
  expect(needed()).toEqual([])
  put('package.json', 'pnpm-lock.yaml', 'Cargo.toml', 'requirements.txt')
  expect(needed()).toEqual(['node', 'pnpm', 'cargo', python])
  put('uv.lock')
  expect(needed()).toEqual(['node', 'pnpm', 'cargo', 'uv'])
  put('bun.lock')
  expect(needed()).toEqual(['bun', 'cargo', 'uv'])
})

it('the worst level wins', () => {
  const at = (...levels: Check['level'][]): Check[] => levels.map((level) => ({ group: 'tools', id: 'x', level, message: '', fix: null }))
  expect([worst(at('pass', 'warn')), worst(at('fail', 'warn')), worst([])]).toEqual(['warn', 'fail', 'pass'])
})

it.skipIf(process.platform === 'win32')('the cosmo command is found by its exact name', () => {
  vi.stubEnv('COSMO_CLI_DIR', bin)
  vi.stubEnv('PATH', work())
  vi.stubEnv('COSMO_CONFIG_DIR', work())
  // The app itself, on a disk that ignores case.
  program('Cosmo', 'exit 1')
  expect(cosmoCli()).toBeNull()
  fs.rmSync(path.join(bin, 'Cosmo'))
  program('cosmo', 'exit 0')
  expect(cosmoCli()).toBe(path.join(bin, 'cosmo'))

  // In a terminal that is not Cosmo's own: the one the app wrote for its terminals.
  vi.stubEnv('COSMO_CLI_DIR', '')
  const own = path.join(process.env.COSMO_CONFIG_DIR!, 'bin')
  fs.mkdirSync(own)
  fs.writeFileSync(path.join(own, 'cosmo'), '')
  expect(cosmoCli()).toBe(path.join(own, 'cosmo'))
})

describe.skipIf(process.platform === 'win32')('the checks', () => {
  const levels = async (where: string | null): Promise<Record<string, Check['level']>> =>
    Object.fromEntries((await run(where, AppConfig.default())).map((check) => [check.id, check.level]))

  it('say what is missing', async () => {
    put('Cargo.toml')
    expect(await levels(work())).toEqual({
      'tool.git': 'fail',
      'tool.cargo': 'fail',
      'agent.cli': 'warn',
      'github.cli': 'warn',
      'setup.script': 'pass',
      'cosmo.cli': 'fail'
    })
  })

  it('ask the programs that are there', async () => {
    program('git', 'echo git version 9.9')
    program('gh', 'exit 0')
    program('claude', 'exit 1')
    program('goose', 'exit 1')
    const checks = await run(null, AppConfig.default())
    expect(checks.map((check) => check.group)).toEqual([...checks.map((check) => check.group)].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)))
    const by = new Map(checks.map((check) => [check.id, check]))
    expect(by.get('tool.git')?.message).toContain('git version 9.9')
    expect(by.get('github.cli')?.level).toBe('pass')
    expect(by.get('agent.claude_code')).toMatchObject({ level: 'warn', fix: expect.stringContaining('claude auth login') as string })
    expect(by.get('agent.goose')?.level).toBe('pass')
  })

  it('run no git in a workspace that is not trusted', async () => {
    const log = path.join(root, 'git.log')
    program('git', `echo "$PWD $*" >> '${log}'`)
    fs.mkdirSync(path.join(work(), '.git'))
    expect((await levels(work()))['git.repo']).toBe('warn')
    expect(fs.readFileSync(log, 'utf8')).not.toContain('/work')
  })
})

const ORDER = ['tools', 'agents', 'github', 'git', 'setup', 'cosmo']
