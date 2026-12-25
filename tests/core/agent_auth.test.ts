import { bin, folder, home, program, read, write } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as accounts from '../../src/core/accounts'
import { Accounts } from '../../src/core/accounts'
import * as auth from '../../src/core/agent_auth'
import { AuthStatus } from '../../src/core/agent_auth'
import { parseStatus } from '../../src/core/agent_auth/status_text'
import { ProviderSettings, secrets } from '../../src/core/config'
import { type AgentKind, detect } from '../../src/core/providers'

const settings = (kind: AgentKind, command = `${kind}-not-installed`): ProviderSettings => ({ ...ProviderSettings.default(kind), command })

describe('what a status command says', () => {
  const claude = (code: number, out: string) => parseStatus('claude_json', code, out, '')
  const text = (code: number | null, out: string, err = '') => parseStatus('text', code, out, err)

  it('is read from Claude’s JSON', () => {
    expect(claude(0, '{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com","subscriptionType":"max"}')).toEqual(AuthStatus.of('signed_in', { who: 'me@example.com', method: 'max' }))
    expect(claude(1, '{"loggedIn":false,"authMethod":"none"}')).toEqual(AuthStatus.of('signed_out'))
    expect(claude(0, '{"loggedIn":true,"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}')).toEqual(AuthStatus.of('signed_in', { method: 'API key', via_env: 'ANTHROPIC_API_KEY' }))
    expect(claude(0, 'Logged in as me@example.com\n').who, 'an older one, in words').toBe('me@example.com')
  })

  it.each([
    [0, 'Logged in using ChatGPT\n', { method: 'ChatGPT' }],
    [0, 'Logged in using ChatGPT (Plus)\n', { method: 'ChatGPT (Plus)' }],
    [0, 'Logged in using an API key - sk-proj-***ABCD\n', { method: 'API key' }],
    [0, '\x1b[32m✓\x1b[0m Logged in as dev@corp.io\nEndpoint: https://api2.cursor.sh\n', { who: 'dev@corp.io' }],
    [0, 'Logged in with Builder ID\nEmail: kiro@example.com\n', { who: 'kiro@example.com', method: 'Builder ID' }],
    [0, 'Signed in as octocat!\n', { who: 'octocat' }]
  ])('is read from words: %j %s', (code, said, known) => {
    expect(text(code, '', said)).toEqual(AuthStatus.of('signed_in', known))
  })

  it.each([
    [1, 'Not logged in\n', 'signed_out'],
    [0, '\x1b[31m✗ Not logged in\x1b[0m\n', 'signed_out'],
    [1, '', 'signed_out'],
    // These say nothing about the sign-in.
    [2, "error: unknown command 'status'\n", 'unknown'],
    [1, 'request failed: getaddrinfo ENOTFOUND api.example.com\n', 'unknown'],
    [null, 'Checking…\n', 'unknown']
  ])('may be that there is no sign-in, or nothing: %j %j', (code, said, state) => {
    expect(text(code, said)).toEqual(AuthStatus.of(state as auth.AuthState))
  })

  it('is read from a list of credentials', () => {
    const list = (out: string) => parseStatus('credential_list', 0, out, '')
    expect(list('┌  Credentials ~/x/auth.json\n│\n●  Anthropic oauth\n│\n●  OpenAI api\n│\n└  2 credentials\n')).toEqual(AuthStatus.of('signed_in', { method: 'Anthropic oauth, OpenAI api' }))
    expect(list('┌  Credentials\n│\n└  0 credentials\n').state).toBe('signed_out')
  })
})

describe('a check', () => {
  const none = AuthStatus.of('unknown')
  afterEach(() => {
    for (const name of ['XAI_API_KEY', 'GH_TOKEN', 'COPILOT_HOME']) delete process.env[name]
  })

  it('asks the agent’s status command, and nothing else', async () => {
    const codex = settings('codex', program('auth-codex', "fs.appendFileSync(__dirname + '/codex.args', args.join(' ') + ' in ' + process.cwd() + '\\n'); console.error('Logged in using ChatGPT')"))
    expect(await auth.check(codex, null)).toEqual(AuthStatus.of('signed_in', { method: 'ChatGPT' }))
    expect(read(path.join(bin, 'codex.args'))).toBe(`login status in ${home}\n`)
  })

  it('looks at the account’s own folder, with the user’s variables', async () => {
    const show = program('auth-env', "console.log('Logged in as ' + [path.basename(path.dirname(process.env.CODEX_HOME)), process.env.MINE].join('+'))")
    const account = accounts.update((all) => Accounts.add(all, 'codex', ''))
    const mine = { ...settings('codex', show), env: new Map([['MINE', 'x'], [' ', 'ignored']]) }
    expect((await auth.check(mine, account.id)).who).toBe(`${account.id}+x`)
  })

  it('counts login files and variables where no command tells', async () => {
    const grok = settings('grok')
    expect(await auth.check(grok, null), 'Grok keeps its sign-in in one file').toEqual(AuthStatus.of('signed_out'))
    process.env.XAI_API_KEY = 'xai-1'
    expect(await auth.check(grok, null)).toEqual(AuthStatus.of('signed_in', { via_env: 'XAI_API_KEY' }))
    expect(await auth.check({ ...grok, env: new Map([['XAI_API_KEY', '']]) }, null), 'the user took it away').toEqual(AuthStatus.of('signed_out'))
    write(path.join(home, '.grok', 'auth.json'), 'not looked into')
    expect(await auth.check(grok, null)).toEqual(AuthStatus.of('signed_in'))
    write(path.join(home, '.grok', 'auth.json'), '{}')
    expect(await auth.check({ ...grok, env: new Map([['XAI_API_KEY', '']]) }, null), 'its sign-out empties the file and leaves it there').toEqual(AuthStatus.of('signed_out'))
  })

  it('names the user from records that hold no secret', async () => {
    const copilot = settings('copilot')
    expect(await auth.check(copilot, null), 'the keychain is not read').toEqual(none)
    process.env.GH_TOKEN = 'gho_x'
    expect(await auth.check(copilot, null)).toEqual(AuthStatus.of('signed_in', { via_env: 'GH_TOKEN' }))
    process.env.COPILOT_HOME = folder('copilot')
    write(path.join(process.env.COPILOT_HOME, 'config.json'), '{"last_logged_in_user":{"host":"https://github.com","login":"octocat"}}')
    expect(await auth.check(copilot, null)).toEqual(AuthStatus.of('signed_in', { who: 'octocat' }))

    const claude = settings('claude_code')
    const account = accounts.update((all) => Accounts.add(all, 'claude', ''))
    expect(await auth.check(claude, account.id)).toEqual(none)
    write(path.join(accounts.home(account), '.claude.json'), '{"oauthAccount":{"emailAddress":"a@b.co"}}')
    expect(await auth.check(claude, account.id)).toEqual(AuthStatus.of('signed_in', { who: 'a@b.co' }))
    expect(await auth.check(claude, null), 'another account').toEqual(none)
  })

  it('is not needed with an API key from the settings', async () => {
    const key = { ...settings('codex', program('auth-never', "fs.writeFileSync(__dirname + '/asked', '')")), auth: 'api_key' as const }
    await secrets.set('codex', 'sk-1')
    expect(await auth.check(key, null)).toEqual(AuthStatus.of('signed_in', { api_key: true, via_env: 'OPENAI_API_KEY' }))
    expect(fs.existsSync(path.join(bin, 'asked'))).toBe(false)
    await secrets.set('codex', '')
  })
})

it('keeps the answer to the last question', async () => {
  // Signing in ends while an older check still runs: that one's answer is already out of date.
  const state = write(path.join(folder(), 'state'), 'Not logged in')
  const slow = program('auth-slow', `const said = fs.readFileSync(${JSON.stringify(state)}, 'utf8'); fs.writeFileSync(${JSON.stringify(state)}, 'Logged in as me'); setTimeout(() => console.log(said), 50)`)
  const codex = settings('codex', slow)
  let news = 0
  const off = detect.onChange(() => news++)
  const first = auth.refresh(codex, null)
  while (read(state) === 'Not logged in') await new Promise((resolve) => setTimeout(resolve, 5))
  expect([auth.cached('codex', null), auth.checking('codex', null)]).toEqual([null, true])
  const second = auth.refresh(codex, null)
  await first
  expect(auth.checking('codex', null)).toBe(true)
  await second
  off()
  expect([auth.cached('codex', null)?.who, auth.checking('codex', null), auth.cached('codex', 'acct_x')]).toEqual(['me', false, null])
  expect(news).toBeGreaterThanOrEqual(4)
})

describe('signing in and out', () => {
  it('runs the agent’s own command, or the agent', () => {
    const run = (kind: AgentKind, action: auth.Action) => auth.launch(settings(kind), action, null)
    expect(run('claude_code', 'login')).toEqual({ program: 'claude_code-not-installed', args: ['auth', 'login'], env: [], in_agent: null })
    expect(run('codex', 'device_login')?.args).toEqual(['login', '--device-auth'])
    expect(run('codex', 'logout')?.args).toEqual(['logout'])
    expect(run('rovo_dev', 'login')?.args).toEqual(['rovodev', 'auth', 'login'])
    expect(run('droid', 'login')).toMatchObject({ args: [], in_agent: '/login' })
    expect(run('aider', 'login'), 'it asks by itself').toMatchObject({ in_agent: '' })
    expect([run('aider', 'logout'), run('claude_code', 'device_login')]).toEqual([null, null])
    for (const action of ['login', 'device_login', 'logout'] as const) expect(auth.supports('ollama', action)).toBe(false)
  })

  it('shows the link to open and the code to enter', () => {
    const scan = (rows: string[], cols = 200) => Object.values(auth.scan(rows, cols))
    const codex = 'https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A1455'
    expect(scan(['Starting local login server on http://localhost:1455.', 'navigate to this URL to authenticate:', '', codex])).toEqual([codex, null])
    const long = `https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a&scope=user%3Aprofile&state=${'abc123'.repeat(20)}`
    expect(scan(['Use the url below to sign in', '', ...long.match(/.{1,60}/g)!, '', 'Paste code here if prompted >'], 60)).toEqual([long, null])
    expect(scan(['To authenticate, visit https://github.com/login/device and enter code 1234-5678.'])).toEqual(['https://github.com/login/device', '1234-5678'])
    expect(scan(['1. Open this link', '   https://auth.openai.com/codex/device', '2. Enter this one-time code (expires in 15 minutes)', '   ABCD-EF234'])).toEqual(['https://auth.openai.com/codex/device', 'ABCD-EF234'])
    expect(scan(['Logged in. Exit code 0, build 2026-12-10'])).toEqual([null, null])
  })

  it('is offered when a screen asks for it', () => {
    for (const asks of ['Invalid API key · Please run /login', 'Select login method:\n ❯ 1. Claude account', 'Sign in with ChatGPT to use Codex']) expect(auth.asksToSignIn(asks), asks).toBe(true)
    expect(auth.asksToSignIn('Quick safety check: is this a folder you trust?')).toBe(false)
  })
})
