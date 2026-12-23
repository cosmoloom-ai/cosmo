import { bin, folder, home, program, read, readJson, root, write } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as projectEnv from '../../src/core/project_env'
import { ProjectEnv, Secret } from '../../src/core/project_env'

const file = path.join(root, 'config', 'project-env.json')
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
let project: string
beforeEach(() => {
  project = folder('project')
  fs.rmSync(path.join(bin, 'calls'), { force: true })
})

const secret = (name: string, more: Partial<Secret> = {}): Secret => ({ ...Secret.from({ name }), ...more })
const calls = (): string[] => (fs.existsSync(path.join(bin, 'calls')) ? read(path.join(bin, 'calls')).trim().split('\n') : [])
const LOG = "fs.appendFileSync(path.join(__dirname, 'calls'), args.join(' ') + '\\n')\n"

it('reads .env texts like shells do', () => {
  const text = `# comment
export APP_ENV=staging
LOG_LEVEL = debug # trailing
QUOTED="a b\\nc" # note
SINGLE='x # y'
COLOUR=#fff
NONE= # nothing
1BAD=no
not a line
APP_ENV=prod
KEY="-----BEGIN KEY-----
abc=
-----END KEY-----"
URL=http://x/?a=1&b="2"
EMPTY=
`
  expect(Object.fromEntries(projectEnv.parseDotenv(text.replaceAll('\n', '\r\n')))).toMatchObject({ LOG_LEVEL: 'debug', EMPTY: '', URL: 'http://x/?a=1&b="2"' })
  expect(projectEnv.parseDotenv(text)).toEqual([
    ['LOG_LEVEL', 'debug'], ['QUOTED', 'a b\nc'], ['SINGLE', 'x # y'], ['COLOUR', '#fff'], ['NONE', ''], ['APP_ENV', 'prod'],
    ['KEY', '-----BEGIN KEY-----\nabc=\n-----END KEY-----'], ['URL', 'http://x/?a=1&b="2"'], ['EMPTY', '']
  ])
})

it('merges variables and checks their names', () => {
  const env = ProjectEnv.default()
  expect(projectEnv.mergeVars(env, [['A', '1'], ['B', '2']])).toBe(2)
  expect(projectEnv.mergeVars(env, [['A', '1'], ['B', '3']])).toBe(1)
  expect(env.vars).toEqual([['A', '1'], ['B', '3']])
  expect(() => projectEnv.checkName('GOOD_1')).not.toThrow()
  for (const bad of ['1BAD', 'A-B', '', 'BAD NAME']) expect(() => projectEnv.set(project, { ...env, vars: [[bad, '']] }), bad).toThrow(/not a valid variable name/)
})

it('keeps the settings outside the project, those of other projects untouched', () => {
  const other = { vars: [['X', '1']], secrets: [{ ...secret('S', { source: 'aws' }), extra: 1 }], future: true }
  write(file, JSON.stringify({ projects: { '/other': other } }))
  const env: ProjectEnv = { vars: [['APP_ENV', 'staging']], secrets: [secret('TOKEN', { source: 'one_password', reference: 'op://v/i/f' })] }
  projectEnv.set(project, env)
  expect(projectEnv.get(project)).toEqual(env)
  expect(fs.readdirSync(project)).toEqual([])
  expect(readJson(file).projects['/other']).toEqual(other)
  projectEnv.set(project, ProjectEnv.default())
  expect(Object.keys(readJson(file).projects)).toEqual(['/other'])
  // A kind of secret only a newer Cosmo knows does not take the other settings with it.
  write(file, JSON.stringify({ projects: { [projectEnvKey()]: { vars: [['A', '1']], secrets: [{ name: 'N', source: 'vault' }] } } }))
  expect(projectEnv.get(project)).toEqual({ vars: [['A', '1']], secrets: [secret('N')] })
})

const projectEnvKey = (): string => {
  projectEnv.set(project, { vars: [['A', '1']], secrets: [] })
  return Object.keys(readJson(file).projects).find((key) => key.includes(path.basename(project).toLowerCase()) || key.includes(path.basename(project)))!
}

describe('secrets', () => {
  it('come from the keychain, over the plain variables', async () => {
    projectEnv.set(project, { vars: [['TOKEN', 'plain'], ['A', '1']], secrets: [secret('TOKEN')] })
    expect(await projectEnv.check(project)).toEqual([{ name: 'TOKEN', error: 'no value stored on this device' }])
    expect(await projectEnv.resolve(project), 'one that is missing is left out').toEqual([['TOKEN', 'plain'], ['A', '1']])
    await projectEnv.setValue(project, 'TOKEN', 's3cret')
    expect(await projectEnv.resolve(project), 'asked again after a change').toEqual([['TOKEN', 's3cret'], ['A', '1']])
    expect(read(file)).not.toContain('s3cret')
    await projectEnv.setValue(project, 'TOKEN', '')
    expect((await projectEnv.check(project))[0]!.error).toBe('no value stored on this device')
  })

  it('are read once for all terminals that start, failures too, outside the project', async () => {
    program('op', `${LOG}fs.appendFileSync(path.join(__dirname, 'calls'), process.cwd() + '\\n')\nif (args[2] === 'op://v/bad/f') { console.error('not signed in'); process.exit(1) }\nprocess.stdout.write('from ' + args[2])`)
    projectEnv.set(project, { vars: [], secrets: [secret('GOOD', { source: 'one_password', reference: 'op://v/i/f', account: 'me' }), secret('BAD', { source: 'one_password', reference: 'op://v/bad/f' })] })
    const good = [['GOOD', 'from op://v/i/f']]
    expect(await Promise.all([1, 2, 3].map(() => projectEnv.resolve(project)))).toEqual([good, good, good])
    expect(await projectEnv.resolve(project)).toEqual(good)
    expect(calls()).toEqual(['read --no-newline op://v/i/f --account me', home, 'read --no-newline op://v/bad/f', home])
    expect(await projectEnv.check(project), 'Check reads afresh').toEqual([{ name: 'GOOD', error: null }, { name: 'BAD', error: 'op: not signed in' }])
    expect(calls().length).toBe(8)
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] })
    await projectEnv.resolve(project)
    vi.useRealTimers()
    expect(calls().length, 'a minute later they are read again').toBe(12)
  })

  it('may be a field of one in AWS', async () => {
    program('aws', `${LOG}console.log(args.includes('plain') ? 'hello' : '{"user":"me","port":5432}')`)
    const aws = (name: string, more: Partial<Secret>): Secret => secret(name, { source: 'aws', reference: 'db', ...more })
    projectEnv.set(project, { vars: [], secrets: [aws('USER', { json_key: 'user', region: 'eu-1', profile: 'p' }), aws('PORT', { json_key: 'port' }), aws('ALL', {}), aws('NO', { json_key: 'x' }), aws('TEXT', { reference: 'plain', json_key: 'x' }), aws('EMPTY', { reference: ' ' })] })
    expect(await projectEnv.resolve(project)).toEqual([['USER', 'me'], ['PORT', '5432'], ['ALL', '{"user":"me","port":5432}']])
    expect(calls()).toContain('secretsmanager get-secret-value --secret-id db --query SecretString --output text --region eu-1 --profile p')
    expect((await projectEnv.check(project)).flatMap(({ error }) => error ?? [])).toEqual(['the secret has no key `x`', 'the secret is not JSON, so it has no key `x`', 'no secret id'])
  })

  it('of 1Password need a reference', async () => {
    projectEnv.set(project, { vars: [], secrets: [secret('T', { source: 'one_password', reference: '--help' })] })
    expect((await projectEnv.check(project))[0]!.error).toContain('op://')
    expect(calls()).toEqual([])
  })
})

it('tells a terminal where it is', async () => {
  projectEnv.set(project, { vars: [['COSMO_PANE_ID', 'fake']], secrets: [] })
  const env = new Map(await projectEnv.terminalEnv(project, 'term-1'))
  expect([env.get('COSMO_ENV'), env.get('COSMO_PANE_ID'), env.get('COSMO_WORKSPACE')]).toEqual(['1', 'term-1', project])
})

it('finds the scripts of a Conductor project', () => {
  expect(projectEnv.conductorScripts(project)).toBeNull()
  write(path.join(project, 'conductor.json'), '\uFEFF{"scripts":{"setup":" npm install ","run":"npm run dev","archive":""}}')
  expect(projectEnv.conductorScripts(project)).toEqual({ setup: 'npm install', run: 'npm run dev', archive: null })
  write(path.join(project, 'conductor.json'), '{"scripts":[]}')
  expect(projectEnv.conductorScripts(project)).toBeNull()
})
