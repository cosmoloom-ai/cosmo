import { bin, folder, home, program, read, root } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppConfig, ProviderSettings, secrets } from '../../src/core/config'
import { AgentKind, AgentSpec, answersHeadless, complete, detect, Effort, type Env, models, opencodeMajor, Permission, resolveCommand } from '../../src/core/providers'
import { readAnswer } from '../../src/core/providers/complete'
import { versionMajor } from '../../src/core/providers/opencode'

const { ModelEntry } = models
const CONFIG = 'OPENCODE_CONFIG_CONTENT'
const settings = (kind: AgentKind, more: Partial<ProviderSettings> = {}): ProviderSettings => ({ ...ProviderSettings.default(kind), ...more })
const listed = (...entries: [id: string, ...efforts: string[]][]): models.ListedModels => ({
  at: 1, with_levels: true, models: entries.map(([id, ...efforts]) => ({ ...ModelEntry.new_(id), efforts }))
})
const start = (s: ProviderSettings, model = 'default', effort: Effort = 'default', permission: Permission = 'cli', prompt = '') => AgentKind.launch(s.kind, s, model, effort, permission, prompt)
const last = (env: Env, name: string): string | undefined => env.findLast(([key]) => key === name)?.[1]
/** An OpenCode of this version. */
const opencode = (version: string): string => program(`opencode-${version}`, `console.log('opencode v${version}')`)

describe('the catalogue', () => {
  it('describes each agent once, with levels Cosmo knows', () => {
    const all = AgentKind.all()
    expect(new Set(all).size).toBe(all.length)
    expect(all.length).toBeGreaterThanOrEqual(40)
    for (const kind of all) {
      const spec = AgentKind.spec(kind)
      expect(spec.command && spec.name && spec.homepage, kind).toBeTruthy()
      expect(spec.key_env === null, kind).toBe(spec.key_slot === null)
      for (const level of spec.effort?.levels ?? []) expect(Effort.fromLevel(level), `${kind}: ${level}`).not.toBeNull()
    }
  })

  it('gives every prompt to its agent exactly once', async () => {
    const prompt = 'Read /tmp/space here/ö.md'
    for (const kind of AgentKind.all()) {
      const s = settings(kind, kind === 'opencode' ? { command: opencode('1.2.0') } : {})
      const silent = await start(s)
      expect(silent.program, kind).toBeTruthy()
      expect([silent.typed, silent.args.includes('')], kind).toEqual([null, false])
      const asked = await start(s, 'default', 'default', 'cli', prompt)
      expect([...asked.args, asked.typed ?? ''].filter((arg) => arg.includes(prompt)).length, kind).toBe(1)
    }
  })

  it('reads an id or a mode of a newer Cosmo as the default', () => {
    expect([AgentKind.from('antigravity'), AgentKind.from('from-the-future'), AgentKind.fromId('from-the-future')]).toEqual(['antigravity', 'claude_code', null])
    expect([Permission.from('full'), Permission.from('root')]).toEqual(['full', 'cli'])
    expect(['high', 'galactic', '--flag', 'two words', 7].map(Effort.from), 'the CLIs say which levels there are').toEqual(['high', 'galactic', 'default', 'default', 'default'])
  })

  it('never offers a shell pipe as an install command on Windows', () => {
    const { platform } = process
    const hints = (name: NodeJS.Platform) => {
      Object.defineProperty(process, 'platform', { value: name })
      try {
        return AgentKind.all().map((kind) => AgentSpec.installHint(AgentKind.spec(kind)))
      } finally {
        Object.defineProperty(process, 'platform', { value: platform })
      }
    }
    expect(hints('darwin')[0]).toMatch(/^curl /)
    expect(hints('win32')[0]).toMatch(/^powershell\.exe .*claude\.ai\/install\.ps1/)
    expect(hints('win32').filter((hint) => hint && !/^(npm|powershell\.exe) /.test(hint))).toEqual([])
  })
})

it('never gives a member more than its leader', () => {
  expect([Permission.clampTo('full', 'plan'), Permission.clampTo('inherit', 'auto'), Permission.clampTo('plan', 'full'), Permission.clampTo('full', 'cli')]).toEqual(['plan', 'auto', 'plan', 'cli'])
})

describe('a launch', () => {
  const claude = settings('claude_code')

  it('is the plain command, with only what the user picked', async () => {
    expect(await start(claude, 'default', 'default', 'cli', 'Read brief.md')).toEqual({ program: 'claude', args: ['--', 'Read brief.md'], env: [], typed: null })
    expect((await start(settings('grok'), 'grok-4.7', 'max', 'full', 'go')).args).toEqual(['--permission-mode', 'bypassPermissions', '--model', 'grok-4.7', '--effort', 'xhigh', '--', 'go'])
    expect((await start(settings('codex'), 'default', 'low', 'plan', 'go')).args).toEqual(['-a', 'on-request', '-s', 'read-only', '-c', 'approvals_reviewer=user', '-c', 'model_reasoning_effort=low', '--', 'go'])
    expect(await start(settings('aider'), 'x', 'high', 'auto', 'go'), 'typed into its UI').toMatchObject({ args: ['--model', 'x', '--reasoning-effort', 'high'], typed: 'go' })
    expect((await start(settings('goose'), 'default', 'default', 'full', 'go')).env).toEqual([['GOOSE_MODE', 'auto']])
    expect((await start(settings('hermes'), 'default', 'default', 'cli', 'go')).args).toEqual(['chat', '--tui', '--query=go'])
  })

  it('puts a resume where the CLI wants it', async () => {
    const resume = async (kind: AgentKind, extra: string[] = []) => (await AgentKind.launchWith(kind, settings(kind), 'default', 'default', 'cli', 'more', extra, 'abc')).args
    expect(await resume('claude_code', ['--settings', 's.json'])).toEqual(['--resume', 'abc', '--settings', 's.json', '--', 'more'])
    expect(await resume('codex')).toEqual(['resume', 'abc', '--', 'more'])
    expect(await resume('aider'), 'it cannot').toEqual([])
  })

  it('has the user’s variables, and the key when the agent runs on one', async () => {
    const env = new Map([['ANTHROPIC_BASE_URL', 'http://localhost:1'], ['  ', 'ignored']])
    expect((await start({ ...claude, env })).env).toEqual([['ANTHROPIC_BASE_URL', 'http://localhost:1']])
    await secrets.set('claude_code', 'sk-1')
    expect((await start(claude)).env, 'a subscription needs none').toEqual([])
    expect((await start({ ...claude, auth: 'api_key' })).env).toEqual([['ANTHROPIC_API_KEY', 'sk-1']])
    await secrets.set('claude_code', '')
  })

  it('runs local models with Cosmo’s own command', async () => {
    const local = settings('ollama', { ollama_port: 12345 })
    const run = await AgentKind.launchWith('ollama', local, 'qwen3:1.7b', 'default', 'plan', 'hello', [], 'r1')
    expect(run.args).toEqual(['ollama', '--resume', 'r1', '--read-only', '--port', '12345', '--model', 'qwen3:1.7b', '--', 'hello'])
    const flags = async (permission: Permission) => (await start(local, 'x', 'default', permission)).args.filter((arg) => /^--(auto|allow|read)/.test(arg))
    expect([await flags('auto'), await flags('full'), await flags('cli')]).toEqual([['--auto-edit'], ['--allow-all'], []])
  })

  it('points Codex and Aider at a local model only when it was picked', async () => {
    const config = AppConfig.load()
    Object.assign(AppConfig.providerMut(config, 'ollama'), { ollama_port: 12345, listed: listed(['qwen:7b']) })
    for (const [kind, sign] of [['codex', '--oss'], ['aider', 'ollama_chat/qwen:7b']] as const) {
      // Whatever address the user set for the agent's own service.
      const s = { ...AppConfig.provider(config, kind), env: new Map([['OLLAMA_HOST', 'elsewhere'], ['OLLAMA_API_BASE', 'elsewhere']]) }
      expect(models.modelChoices(s).at(-1)!.id).toBe('ollama:qwen:7b')
      const run = await start(s, 'ollama:qwen:7b')
      expect(run.args).toContain(sign)
      expect(last(run.env, kind === 'codex' ? 'OLLAMA_HOST' : 'OLLAMA_API_BASE')).toBe('http://127.0.0.1:12345')
      expect((await start(s)).args).not.toContain('--oss')
    }
  })

  it('finds an agent by its other command name', () => {
    const { command, aliases } = AgentKind.spec('cursor')
    expect(resolveCommand(settings('cursor'))).toBe(command)
    expect(resolveCommand(settings('cursor', { command: '/my/agent' }))).toBe('/my/agent')
    expect(Array.isArray(aliases)).toBe(true)
  })
})

describe('the level of a run', () => {
  const codexLevel = async (s: ProviderSettings, model: string, effort: Effort) =>
    (await start(s, model, effort)).args.find((arg) => arg.startsWith('model_reasoning_effort='))?.split('=')[1]

  it('is one the model takes', async () => {
    const codex = settings('codex', { listed: listed(['big', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], ['small', 'low', 'medium', 'high']) })
    expect(await Promise.all([codexLevel(codex, 'big', 'max'), codexLevel(codex, 'big', 'low'), codexLevel(codex, 'big', 'default')])).toEqual(['max', 'low', undefined])
    // Codex refuses a level the model lacks.
    expect(await Promise.all([codexLevel(codex, 'small', 'max'), codexLevel(codex, 'small', 'high')])).toEqual([undefined, 'high'])
    expect(await Promise.all([codexLevel(codex, 'default', 'max'), codexLevel(codex, 'other', 'medium')]), 'no levels known').toEqual(['high', 'medium'])
  })

  it('picks Antigravity’s model of that level', async () => {
    const agy = settings('antigravity', { listed: listed(['gemini-4-neon-high'], ['gemini-4-neon-medium'], ['gemini-4-neon-low']) })
    expect((await start(agy, 'gemini-4-neon', 'low')).args).toEqual(['--model', 'gemini-4-neon-low', '--effort', 'low'])
    expect((await start(agy, 'gemini-4-neon')).args).toEqual(['--model', 'gemini-4-neon-high'])
  })

  it('is a variant of the model in OpenCode 2', async () => {
    const s = settings('opencode2', { listed: listed(['opencode/thinker', 'none', 'low', 'high', 'xhigh'], ['opencode/plain']) })
    const model = async (id: string, effort: Effort) => JSON.parse(last((await start(s, id, effort)).env, CONFIG)!).model
    expect(await Promise.all((['high', 'max', 'low', 'medium', 'default'] as const).map((effort) => model('opencode/thinker', effort)))).toEqual(
      ['#high', '#xhigh', '#low', '', ''].map((variant) => `opencode/thinker${variant}`))
    expect(await model('opencode/plain', 'high')).toBe('opencode/plain')
  })
})

describe('OpenCode', () => {
  it('tells its version', () => {
    expect(['opencode v2.4.5\n', '1.14.2', 'v10.0.1-beta', 'unknown', 'version 2'].map(versionMajor)).toEqual([2, 1, 10, null, null])
  })

  it('gets its model as its version takes it', async () => {
    const model = 'anthropic/claude-sonnet-5-5'
    const v1 = settings('opencode', { command: opencode('1.14.2') })
    const one = await start(v1, model)
    expect(one.args).toEqual(['--model', model])
    expect(last(one.env, CONFIG)).toBeUndefined()

    const mine = '{"theme":"mine"}'
    const v2 = settings('opencode', { command: opencode('2.0.1'), env: new Map([[CONFIG, mine]]) })
    const two = await start(v2, model)
    expect(two.args).toEqual([])
    expect(JSON.parse(last(two.env, CONFIG)!)).toEqual({ theme: 'mine', model })
    // MCP delivery adds its servers to the same variable.
    expect(await AgentKind.configEnv('opencode', v2, model, 'default', [[CONFIG, mine]])).toEqual([[CONFIG, JSON.stringify({ theme: 'mine', model })]])
    expect(await AgentKind.configEnv('opencode', v1, model, 'default', [])).toEqual([])

    // A rewrite would lose the comment: the user's text stays, and no model is given.
    const commented = { ...v2, env: new Map([[CONFIG, '{ // mine\n}']]) }
    const three = await start(commented, model)
    expect([three.args, last(three.env, CONFIG)]).toEqual([[], '{ // mine\n}'])
  })

  it('gets a server of its own in its terminal where it has one: the shared one never hears of the model', async () => {
    const command = program('opencode-own', `console.log(args[0] === '--help' ? 'FLAGS\\n  --standalone  Run with a private server' : '2.6.7')`)
    const settings = { ...ProviderSettings.default('opencode'), command }
    expect((await start(settings, 'default')).args).toEqual(['--standalone'])
    const { args } = await AgentKind.launchWith('opencode', settings, 'default', 'default', 'cli', '', [], 'ses_1')
    expect(args).toEqual(['--standalone', '--session', 'ses_1'])
  })

  it('is asked for its version once, and again after an upgrade', async () => {
    const asked = path.join(bin, 'opencode-asked')
    const install = (version: string) => program('opencode-up', `fs.appendFileSync(${JSON.stringify(asked)}, 'x'); console.log('${version}')`)
    const command = install('1.9.0')
    expect(await Promise.all([1, 2, 3].map(() => opencodeMajor(command)))).toEqual([1, 1, 1])
    expect(read(asked)).toBe('x')
    install('2.10.00')
    expect(await opencodeMajor(command)).toBe(2)
    expect(await opencodeMajor(path.join(bin, 'not-there'))).toBeNull()
  })
})

it('what the user gave Claude Code itself can be left out of its sessions', async () => {
  const args = async (more: object): Promise<string[]> => (await start(settings('claude_code', more), 'default', 'default', 'cli', '')).args
  expect(await args({})).toEqual([])
  expect(await args({ own_skills: false })).toEqual(['--disable-slash-commands'])
  expect(await args({ own_servers: false })).toEqual(['--strict-mcp-config'])
  expect((await start(settings('codex', { own_skills: false, own_servers: false }), 'default', 'default', 'cli', '')).args, 'no flag for it').toEqual([])
})

describe('a one-shot answer', () => {
  /** An agent that writes down how it was run and answers. */
  const echo = (name: string, more = '') => program(name, `const input = fs.readFileSync(0, 'utf8')\n${more}\nconsole.log(JSON.stringify({ args, input, cwd: process.cwd(), mine: process.env.MINE }))`)

  it('comes from the agent’s read-only headless mode', async () => {
    const cwd = folder('work')
    const env = new Map([['MINE', 'x']])
    const ask = async (kind: AgentKind, model: string) => JSON.parse(await complete(settings(kind, { command: echo(`echo-${kind}`), env, extra_args: ['--extra'] }), model, 'What?', cwd))
    expect(await ask('claude_code', 'opus')).toEqual({ args: ['-p', '--output-format', 'text', '--model', 'opus', '--permission-mode', 'plan', '--disable-slash-commands', '--strict-mcp-config', '--extra'], input: 'What?', cwd, mine: 'x' })
    expect((await ask('codex', 'default')).args).toEqual(['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--extra', '-'])
    expect((await ask('opencode', 'a/b')).args).toEqual(['run', '--agent', 'plan', '--archived', '--model', 'a/b', '--extra'])
    expect(await ask('antigravity', 'gemini-3-pro')).toMatchObject({ args: ['--mode', 'plan', '--model', 'gemini-3-pro', '--extra', '--print=What?'], input: '' })
    expect(['antigravity', 'claude_code', 'opencode', 'ollama', 'grok'].map((kind) => answersHeadless(kind as AgentKind))).toEqual([true, true, true, true, false])
  })

  it('says what went wrong', async () => {
    const ask = (command: string) => complete(settings('claude_code', { command }), 'default', 'x', root)
    await expect(ask(path.join(bin, 'not-there'))).rejects.toThrow(/^Claude Code is not available\. Install it/)
    await expect(ask(program('fails', "console.error('usage limit reached'); process.exit(1)"))).rejects.toThrow(/^Claude Code: .*usage limit reached/s)
    await expect(ask(program('silent', ''))).rejects.toThrow('Claude Code returned nothing')
    await expect(complete(settings('antigravity', { command: echo('agy-long') }), 'default', 'x'.repeat(200_000), root)).rejects.toThrow(/too long for Antigravity \(195 KB\)/)
    await expect(complete(settings('grok'), 'default', 'x', root), 'no app to show a session').rejects.toThrow(/answers only in a Cosmo session/)
  })

  it('is read from the vendors’ replies', () => {
    const said = (api: Parameters<typeof readAnswer>[0], reply: object, status = 200) => readAnswer(api, status, JSON.stringify(reply))
    expect(said('anthropic', { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], stop_reason: 'end_turn' })).toBe('ab')
    expect(said('open_ai', { choices: [{ message: { content: 'a' }, finish_reason: 'stop' }] })).toBe('a')
    expect(said('gemini', { candidates: [{ content: { parts: [{ text: 'a' }] } }] })).toBe('a')
    expect(() => said('anthropic', { error: { message: 'invalid x-api-key' } }, 401)).toThrow('invalid x-api-key')
    expect(() => said('open_ai', {}, 500)).toThrow('the API answered with status 500')
    expect(() => said('open_ai', { choices: [{ message: { content: 'half' }, finish_reason: 'length' }] }), 'half an answer is none').toThrow(/longer than the API allows/)
    expect(() => said('gemini', { candidates: [] })).toThrow('empty answer')
    expect(() => readAnswer('gemini', 502, '<html>')).toThrow(/unexpected answer from the API \(status 502\)/)
  })
})

it('finds the installed agents on PATH, all in one check', async () => {
  const usual = process.env.PATH
  const dir = folder('path')
  const cmd = process.platform === 'win32' ? '.cmd' : ''
  for (const name of ['claude', 'grok', 'opencode']) fs.copyFileSync(name === 'opencode' ? opencode('2.0.1') : program(name, ''), path.join(dir, name + cmd))
  for (const name of ['claude', 'grok', 'opencode']) fs.chmodSync(path.join(dir, name + cmd), 0o755)
  fs.writeFileSync(path.join(dir, 'codex'), 'not a program', { mode: 0o644 })
  let news = 0
  const off = detect.onChange(() => news++)
  try {
    process.env.PATH = dir
    expect(detect.installed('claude_code'), 'not checked yet').toBeNull()
    const config = AppConfig.load()
    await Promise.all([detect.refresh(config), detect.refresh(config)])
    expect(news).toBe(1)
    expect((['claude_code', 'grok', 'opencode', 'codex', 'aider'] as const).map(detect.installed)).toEqual([true, true, true, false, false])
    expect([detect.hidden('opencode2'), detect.listed().includes('opencode2'), detect.listed().includes('codex')], 'OpenCode is version 2 itself').toEqual([true, false, true])
  } finally {
    off()
    process.env.PATH = usual
  }
  expect(fs.readdirSync(home), 'nothing written to the home').toEqual([])
})
