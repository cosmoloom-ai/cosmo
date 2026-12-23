import { folder, home, read, readJson, root, write } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import * as accounts from '../../src/core/accounts'
import { type Account, Accounts, Provider } from '../../src/core/accounts'

const unix = process.platform !== 'win32'
const isLink = (file: string): boolean => fs.lstatSync(file).isSymbolicLink()
const add = (provider: Provider, label = ''): Account => accounts.update((all) => Accounts.add(all, provider, label))

describe('the list', () => {
  it('names new accounts and keeps one active per provider', () => {
    const all = Accounts.default()
    const one = Accounts.add(all, 'claude', ' ')
    const two = Accounts.add(all, 'claude', ' work ')
    const codex = Accounts.add(all, 'codex', '')
    expect([one.label, two.label, codex.label]).toEqual(['Claude 1', 'work', 'Codex 1'])
    expect(one.id).toMatch(/^acct_\w+$/)

    Accounts.setActive(all, 'claude', codex.id)
    expect(Accounts.active(all, 'claude'), 'an account of another provider').toBeNull()
    Accounts.setActive(all, 'claude', one.id)
    expect(Accounts.active(all, 'claude')).toBe(one)
    Accounts.remove(all, one.id)
    expect(Accounts.active(all, 'claude'), 'back on the System default').toBeNull()
    expect(all.active).toEqual({})
  })

  it('goes round the accounts that are not on a usage limit', () => {
    const all = Accounts.default()
    expect(Accounts.nextLane(all, 'claude', null, 0), 'no saved account, nothing to switch to').toBeNull()
    const [one, two] = [Accounts.add(all, 'claude', '').id, Accounts.add(all, 'claude', '').id]
    const next = (current: string | null, at: number) => Accounts.nextLane(all, 'claude', current, at)
    expect([next(null, 100), next(one, 100), next(two, 100)]).toEqual([{ account: one }, { account: two }, { account: null }])
    Accounts.coolDown(all, 'claude', null, 200, 100)
    expect(next(two, 100)).toEqual({ account: one })
    Accounts.coolDown(all, 'claude', one, 200, 100)
    expect(next(two, 100), 'every other one is on a limit').toBeNull()
    expect([Accounts.coolingUntil(all, 'claude', one, 100), Accounts.coolingUntil(all, 'claude', one, 200)]).toEqual([200, null])
    expect(next(two, 300), 'limits end').toEqual({ account: null })
    Accounts.coolDown(all, 'codex', null, 500, 300)
    expect(all.cooldowns, 'and are forgotten').toEqual({ 'codex:system': 500 })
  })

  it('is one file for both apps, and keeps what a newer Cosmo wrote', () => {
    const file = path.join(root, 'config', 'accounts.json')
    const saved = {
      list: [{ id: 'acct_1', provider: 'claude', label: 'me', added: 5, colour: 'red' }, { id: 'acct_2', provider: 'newcomer', label: 'x', added: 6 }],
      active: { claude: 'acct_1', newcomer: 'acct_2' },
      auto_switch: true,
      future: 1
    }
    write(file, JSON.stringify(saved))
    expect(Accounts.active(accounts.get(), 'claude')?.label).toBe('me')
    accounts.update((all) => void (all.list[0]!.label = 'you'))
    saved.list[0]!.label = 'you'
    expect(read(file)).toBe(JSON.stringify(saved, null, 2))
    expect(Accounts.get(accounts.get(), 'acct_1')?.label).toBe('you')

    // The `cosmo` command and the background core write it, too.
    saved.list[0]!.label = 'someone else'
    write(file, JSON.stringify(saved))
    expect(Accounts.get(accounts.get(), 'acct_1')?.label).toBe('someone else')
    fs.rmSync(file)
    expect(accounts.get().list).toEqual([])
  })

  it('refuses to change a damaged file', () => {
    const file = write(path.join(root, 'config', 'accounts.json'), '{ "list": [')
    expect(() => add('codex')).toThrow(/not valid JSON/)
    expect(fs.existsSync(file), 'kept aside, not replaced').toBe(false)
  })
})

describe('what points an agent at an account', () => {
  it('is its folder, and nothing for the System default', () => {
    const account = add('codex', 'x')
    const dir = path.join(root, 'config', 'accounts', 'codex', account.id, 'home')
    expect(accounts.home(account)).toBe(dir)
    expect(accounts.launchEnv('codex', account.id)).toEqual([['CODEX_HOME', dir]])
    expect(accounts.launchEnv('codex', null)).toEqual([])
    expect(accounts.launchEnv('claude_code', account.id), 'a Codex account never reaches Claude').toEqual([])
    expect(accounts.homeFor('codex', account.id)).toBe(dir)
    expect([accounts.homeFor('codex', null), accounts.homeFor('codex', 'gone')]).toEqual(Array(2).fill(path.join(home, '.codex')))
    expect(accounts.homeFor('claude', null)).toBe(path.join(home, '.claude'))
    expect(accounts.envFor('claude', '/h')).toEqual([['CLAUDE_CONFIG_DIR', '/h']])
  })

  it('follows the folders the user moved', () => {
    process.env.CODEX_HOME = '/elsewhere'
    expect(Provider.systemHome('codex')).toBe('/elsewhere')
    delete process.env.CODEX_HOME
  })

  it.runIf(unix)('is a whole home for Antigravity', () => {
    expect(Provider.of('antigravity')).toBe('antigravity')
    const env = accounts.envFor('antigravity', '/h/agy')
    expect(env[0]).toEqual(['HOME', '/h/agy'])
    expect(env.length).toBe(process.platform === 'linux' ? 2 : 1)
  })
})

describe('an account folder', () => {
  const claude = path.join(home, '.claude')
  const codex = path.join(home, '.codex')

  it('shares Claude’s folders and conversations, never a login or settings', async () => {
    write(path.join(claude, 'commands', 'fix.md'), 'Fix it')
    write(path.join(claude, 'projects', 'p', 'one.jsonl'), 'x\n')
    for (const own of ['.credentials.json', 'settings.json']) write(path.join(claude, own), '{}')
    write(path.join(claude, 'statsig', 'x'))
    write(path.join(claude, 'CLAUDE.md'), 'be nice')
    const [one, two] = [add('claude'), add('claude')]
    const dir = accounts.home(one)
    await accounts.prepareHome(one)
    expect(read(path.join(dir, 'commands', 'fix.md'))).toBe('Fix it')
    expect(isLink(path.join(dir, 'projects')) && fs.existsSync(path.join(dir, 'projects', 'p', 'one.jsonl'))).toBe(true)
    for (const own of ['.credentials.json', 'settings.json', 'statsig']) expect(fs.existsSync(path.join(dir, own)), own).toBe(false)
    expect(read(path.join(dir, 'CLAUDE.md')), 'imported, not copied').toBe('@~/.claude/CLAUDE.md\n')
    if (unix) expect(fs.statSync(dir).mode & 0o777).toBe(0o700)

    // A login lands in its own folder only.
    expect(accounts.signedIn(one)).toEqual({ signed_in: false, who: null })
    write(path.join(dir, '.credentials.json'), '{}')
    write(path.join(dir, 'CLAUDE.md'), 'mine')
    await Promise.all([accounts.prepareHome(one), accounts.prepareHome(one), accounts.prepareHome(two)])
    expect(read(path.join(dir, 'CLAUDE.md')), 'the account’s own memory stays').toBe('mine')
    expect([one, two].map((a) => accounts.signedIn(a).signed_in)).toEqual([true, false])
    write(path.join(accounts.home(two), '.claude.json'), '{"oauthAccount":{"emailAddress":"a@b.co"}}')
    expect(accounts.signedIn(two)).toEqual({ signed_in: true, who: 'a@b.co' })

    // Removing it takes its folder, and nothing its links point at.
    await accounts.deleteHome(one)
    expect(fs.existsSync(path.dirname(dir))).toBe(false)
    expect(fs.existsSync(path.join(claude, 'commands', 'fix.md')) && fs.existsSync(path.join(claude, 'projects', 'p', 'one.jsonl'))).toBe(true)
    expect(fs.existsSync(accounts.home(two))).toBe(true)
  })

  it('gives the conversations it kept by itself to the shared folder', async () => {
    const account = add('claude')
    const dir = accounts.home(account)
    write(path.join(dir, 'projects', 'C--w', 'mine.jsonl'), 'a\n')
    write(path.join(claude, 'projects', 'C--w', 'theirs.jsonl'), 'b\n')
    write(path.join(dir, 'history.jsonl'), '{"p":0}\n{"p":1}')
    write(path.join(claude, 'history.jsonl'), '{"p":0}\n')
    await accounts.prepareHome(account)
    expect(isLink(path.join(dir, 'projects'))).toBe(true)
    expect(read(path.join(claude, 'projects', 'C--w', 'mine.jsonl'))).toBe('a\n')
    expect(read(path.join(dir, 'projects', 'C--w', 'theirs.jsonl'))).toBe('b\n')
    if (unix) {
      expect(isLink(path.join(dir, 'history.jsonl'))).toBe(true)
      expect(read(path.join(claude, 'history.jsonl')), 'no line twice').toBe('{"p":0}\n{"p":1}\n')
    }

    // A file that is in both places is kept in both.
    const other = add('claude')
    const kept = write(path.join(accounts.home(other), 'projects', 'C--w', 'mine.jsonl'), 'other\n')
    await accounts.prepareHome(other)
    expect([read(kept), read(path.join(claude, 'projects', 'C--w', 'mine.jsonl'))]).toEqual(['other\n', 'a\n'])
  })

  it('mirrors Codex’s settings, with the login in the account’s own file', async () => {
    write(path.join(codex, 'config.toml'), 'model = "gpt-5" # mine\n')
    write(path.join(codex, 'auth.json'), '{}')
    write(path.join(codex, 'sessions', '2026', 'x.jsonl'))
    const account = add('codex')
    const config = path.join(accounts.home(account), 'config.toml')
    const mirrored = async (text: string) => {
      write(path.join(codex, 'config.toml'), text)
      await accounts.prepareHome(account)
      return read(config)
    }
    await accounts.prepareHome(account)
    expect(parse(read(config))).toEqual({ model: 'gpt-5', cli_auth_credentials_store: 'file' })
    expect(read(config)).toContain('model = "gpt-5" # mine\n')
    if (unix) expect(fs.statSync(config).mode & 0o777, 'it may hold keys').toBe(0o600)
    expect(fs.existsSync(path.join(accounts.home(account), 'sessions', '2026'))).toBe(true)
    expect(fs.existsSync(path.join(accounts.home(account), 'auth.json'))).toBe(false)
    expect(accounts.signedIn(account).signed_in).toBe(false)

    expect(parse(await mirrored('cli_auth_credentials_store = "keyring"\nmodel = "x"\n'))).toEqual({ cli_auth_credentials_store: 'file', model: 'x' })
    // Text that looks like a table does not hide the key after it.
    const tricky = 'note = """\n[a]\n"""\ncli_auth_credentials_store = "keyring"\n[t]\ncli_auth_credentials_store = 1\n'
    expect(parse(await mirrored(tricky))).toEqual({ note: '[a]\n', cli_auth_credentials_store: 'file', t: { cli_auth_credentials_store: 1 } })
    const last = read(config)
    expect(await mirrored(''), 'the last copy stays').toBe(last)
    expect(await mirrored('not = [valid'), 'Codex tells the user').toBe('cli_auth_credentials_store = "file"\nnot = [valid')
  })

  it.runIf(unix)('is the user’s home for Antigravity, but for its login', async () => {
    write(path.join(home, '.ssh', 'config'))
    write(path.join(home, '.gitconfig'), '[user]')
    write(path.join(home, 'Library', 'Keychains', 'login'))
    write(path.join(home, 'Library', 'Caches', 'c'))
    write(path.join(home, '.gemini', 'config', 'x'))
    const own = path.join(home, '.gemini', 'antigravity-cli')
    write(path.join(own, 'brain', 'c1', 'x'))
    write(path.join(own, 'daemon', 'x'))
    write(path.join(own, 'settings.json'), '{}')
    const account = add('antigravity')
    const dir = accounts.home(account)
    await accounts.prepareHome(account)
    expect(['.ssh', '.gitconfig', '.gemini', '.gemini/config', '.gemini/antigravity-cli/settings.json'].map((name) => isLink(path.join(dir, name)))).toEqual([true, true, false, true, true])
    const agy = path.join(dir, '.gemini', 'antigravity-cli')
    expect(fs.existsSync(path.join(agy, 'brain', 'c1', 'x')) && isLink(path.join(agy, 'conversations'))).toBe(true)
    expect(fs.existsSync(path.join(agy, 'daemon')), 'its running state stays apart').toBe(false)
    if (process.platform === 'darwin') {
      expect(isLink(path.join(dir, 'Library', 'Caches'))).toBe(true)
      expect(fs.existsSync(path.join(dir, 'Library', 'Keychains')), 'the keychain is out of reach').toBe(false)
    }
    // What is new in the home shows up at the next start.
    write(path.join(home, '.newrc'))
    await accounts.prepareHome(account)
    expect(isLink(path.join(dir, '.newrc'))).toBe(true)
    await accounts.deleteHome(account)
    expect(['.ssh/config', '.gemini/antigravity-cli/brain/c1/x', 'Library/Keychains/login'].map((name) => fs.existsSync(path.join(home, name)))).toEqual([true, true, true])
  })
})

it('carries a conversation to a folder that does not share it, the newest turns included', async () => {
  const [from, to] = [folder('from'), folder('to')]
  const source = write(path.join(from, 'projects', 'C--w', 's1.jsonl'), '1\n')
  const target = path.join(to, 'projects', 'C--w', 's1.jsonl')
  expect(await accounts.carryConversation(source, from, to)).toBe(target)
  expect(read(target)).toBe('1\n')
  // It went on there and comes back.
  write(target, '1\n2\n')
  fs.utimesSync(source, 1000, 1000)
  expect(await accounts.carryConversation(target, to, from)).toBe(source)
  expect(read(source)).toBe('1\n2\n')
  fs.utimesSync(target, 1000, 1000)
  write(target, 'old\n')
  fs.utimesSync(target, 1000, 1000)
  await accounts.carryConversation(target, to, from)
  expect(read(source), 'an older copy never replaces a newer one').toBe('1\n2\n')
  await expect(accounts.carryConversation(path.join(to, 'x.jsonl'), from, to)).rejects.toThrow(/is not under/)
  expect(readJson(write(path.join(from, 'x.json'), '1'))).toBe(1)
})
