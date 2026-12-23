import { folder, home, read, readJson, write } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import * as hooks from '../../src/core/agent_integrations'
import { Target } from '../../src/core/agent_integrations'

const unix = process.platform !== 'win32'
afterEach(() => {
  for (const name of ['OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'KIMI_CODE_HOME', 'GROK_HOME']) delete process.env[name]
})

it('knows its agents by several names', () => {
  expect(['kilocode', 'opencode2', 'claude_code'].map(Target.forAgent)).toEqual(['kilo', 'opencode', null])
  expect(Target.parse(' Kimi-Code ')).toBe('kimi')
  expect([Target.reportsState('grok'), Target.reportsState('pi')]).toEqual([false, true])
})

it('gives nothing to an agent that is not installed', () => {
  for (const target of Target.all()) {
    expect(hooks.status(target)).toEqual({ kind: 'no_agent' })
    expect(() => hooks.install(target)).toThrow(/install .* first/)
  }
  expect(fs.readdirSync(home)).toEqual([])
})

describe('a plugin', () => {
  it('is installed, brought up to date and removed', () => {
    fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true })
    fs.mkdirSync(path.join(home, 'xdg', 'kilo'), { recursive: true })
    process.env.OPENCODE_CONFIG_DIR = folder('opencode')
    process.env.XDG_CONFIG_HOME = '~/xdg'
    for (const target of ['pi', 'kilo', 'opencode'] as const) {
      expect(hooks.status(target)).toEqual({ kind: 'missing' })
      expect(hooks.install(target)).toEqual([Target.mainFile(target)])
      expect(hooks.status(target)).toEqual({ kind: 'installed' })
      const text = read(Target.mainFile(target))
      for (const word of [`@cosmo-integration ${target} ${hooks.VERSION}`, 'COSMO_PANE_ID', 'COSMO_ENV']) expect(text).toContain(word)
    }
    expect(fs.existsSync(path.join(home, 'xdg', 'kilo', 'plugin', 'cosmo-agent-state.js'))).toBe(true)

    write(Target.mainFile('pi'), '// COSMO_INTEGRATION_ID=pi\n// COSMO_INTEGRATION_VERSION=1\n')
    expect(hooks.status('pi')).toEqual({ kind: 'outdated', installed: 1 })
    hooks.install('pi')
    expect(hooks.status('pi')).toEqual({ kind: 'installed' })
    expect(hooks.uninstall('pi')).toEqual([Target.mainFile('pi')])
    expect(hooks.status('pi')).toEqual({ kind: 'missing' })
  })

  it('never replaces or removes a file of the user’s', () => {
    fs.mkdirSync(path.join(home, '.config', 'kilo'), { recursive: true })
    const own = write(Target.mainFile('kilo'), '// my plugin\n')
    expect(hooks.status('kilo')).toEqual({ kind: 'missing' })
    expect(() => hooks.install('kilo')).toThrow(/not Cosmo's file/)
    expect(hooks.uninstall('kilo')).toEqual([])
    expect(read(own)).toBe('// my plugin\n')
  })
})

it('gives Grok a hook file of its own', () => {
  fs.mkdirSync(path.join(home, '.grok'), { recursive: true })
  const file = path.join(home, '.grok', 'hooks', 'cosmo.json')
  expect(hooks.install('grok')).toEqual([Target.mainFile('grok'), file])
  expect(readJson(file).hooks.SessionStart[0].hooks[0]).toMatchObject({ type: 'command', command: expect.stringMatching(/cosmo-agent-state\S* session$/), timeout: 10 })
  expect(hooks.status('grok')).toEqual({ kind: 'installed' })
  fs.rmSync(file)
  expect(hooks.status('grok'), 'nothing runs the script').toEqual({ kind: 'missing' })
  hooks.install('grok')
  expect(hooks.uninstall('grok')).toEqual([file, Target.mainFile('grok')])
  write(file, '{"mine": true}')
  expect(hooks.uninstall('grok')).toEqual([])
  expect(fs.existsSync(file)).toBe(true)
})

describe('Kimi’s hooks', () => {
  /** A Kimi folder with this config. */
  function kimi(text: string | Buffer): string {
    process.env.KIMI_CODE_HOME = folder("it's kimi")
    return write(path.join(process.env.KIMI_CODE_HOME, 'config.toml'), text)
  }

  it.each(['\n', '\r\n'])('are a block that comes out without a trace (%j)', (eol) => {
    const theirs = ['# mine', 'default_model = "k2"', '', '[[hooks]]', 'event = "Stop"', 'command = "notify-send done"', ''].join(eol)
    const config = kimi(theirs)
    hooks.install('kimi')
    const text = read(config)
    expect(text.startsWith(theirs)).toBe(true)
    expect(text.replaceAll(eol, '')).not.toContain('\n')
    const list = parse(text).hooks as { event: string; matcher?: string; command: string }[]
    expect(list[0]!.command).toBe('notify-send done')
    expect(list.length).toBe(12)
    expect(list.find((hook) => hook.event === 'PreToolUse')).toMatchObject({ matcher: '^AskUserQuestion$', command: expect.stringMatching(/ blocked$/) })
    expect(read(`${config}.cosmo-backup`)).toBe(theirs)
    hooks.install('kimi')
    expect(read(config), 'twice is once').toBe(text)
    expect(hooks.status('kimi')).toEqual({ kind: 'installed' })
    expect(hooks.uninstall('kimi')).toEqual([config, Target.mainFile('kimi')])
    expect(read(config)).toBe(theirs)
    expect(hooks.uninstall('kimi')).toEqual([])
  })

  it('replace the first version’s block, and count as missing without one', () => {
    const config = kimi('a = 1\n\n# >>> cosmo kimi integration\n[[hooks]]\nevent = "Stop"\ncommand = "x"\n# <<< cosmo kimi integration\nb = 2\n')
    hooks.install('kimi')
    expect(read(config)).toMatch(/^a = 1\n\nb = 2\n\n# --- cosmo/)
    expect(read(config)).not.toContain('>>>')
    write(config, 'a = 1\n')
    expect(hooks.status('kimi')).toEqual({ kind: 'missing' })
  })

  const START = '# --- cosmo: kimi hooks (begin; managed by cosmo integration) ---'
  it.each([
    ['a block without an end', `a = 1\n${START}\n[[hooks]]\nevent = "Stop"\n\n[mine]\nkeep = true\n`],
    ['two starts', `${START}\nmine = 1\n${START}\n# --- cosmo: kimi hooks (end) ---\n`],
    ['no UTF-8', Buffer.from([0x61, 0x3d, 0x22, 0xff, 0x22, 0x0a])],
    ['no TOML', 'a = [\n']
  ])('leave a config with %s alone', (_, content) => {
    const config = kimi(content)
    expect(() => hooks.install('kimi')).toThrow()
    expect(fs.readFileSync(config).equals(Buffer.from(content))).toBe(true)
    expect(hooks.status('kimi').kind).not.toBe('no_agent')
  })

  it.runIf(unix)('go through a link and keep the file’s permissions', () => {
    const config = kimi('x = 1\n')
    const real = write(path.join(folder('dotfiles'), 'kimi.toml'), 'default_model = "k2"\n')
    fs.chmodSync(real, 0o640)
    fs.rmSync(config)
    fs.symlinkSync(real, config)
    hooks.install('kimi')
    expect(fs.lstatSync(config).isSymbolicLink()).toBe(true)
    expect(read(real)).toContain(START)
    expect(fs.statSync(real).mode & 0o777).toBe(0o640)
    hooks.uninstall('kimi')
    expect(read(real)).toBe('default_model = "k2"\n')
  })
})
