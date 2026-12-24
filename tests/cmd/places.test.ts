import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as keychain from '../../src/core/util/keychain'
import { cosmo, usePlace } from './run'

const place = usePlace()

const ok = async (...args: string[]): Promise<string> => {
  const { code, out, err } = await cosmo(args)
  expect({ code, err }, args.join(' ')).toEqual({ code: 0, err: '' })
  return out
}

const git = (...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  })

function repository(): void {
  git('init', '-q', '-b', 'main')
  for (const file of ['src/a.ts', 'docs/b.md']) {
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, 'x\n')
  }
  git('add', 'src', 'docs')
  git('commit', '-qm', 'one')
  workspace_trust.setTrusted(place.root, true)
}

describe('worktrees', () => {
  test('an agent publishes a checkpoint on the one it is in', async () => {
    repository()
    expect(await ok('worktree')).toBe(`name: main\npath: ${place.root}\nbranch: main\nstatus: -\ncomment: -\n`)
    const answer = await ok('worktree', 'set', '--comment', ' tests pass ', '--workspace-status', 'in-review', '--name', 'Shop', '--json')
    expect(JSON.parse(answer)).toEqual({ name: 'Shop', path: place.root, branch: 'main', comment: 'tests pass', workspaceStatus: 'in-review' })
    expect(answer.trim()).not.toContain('\n')
    expect(await ok('worktree', 'current')).toContain('status: in-review\ncomment:\ntests pass\n')
    expect((await cosmo(['worktree', 'set'])).code).toBe(2)
  })

  test('outside a repository it says so', async () => {
    expect((await cosmo(['worktree', 'current'])).err).toBe(`cosmo: ${place.root} is not in a git worktree\n`)
  })

  test('are made, listed and removed with their branch', async () => {
    repository()
    const { code, out } = await cosmo(['worktree', 'create', 'feature/x', '--setup', 'skip', '--json'])
    expect(code).toBe(0)
    const made = JSON.parse(out) as { path: string }
    expect(fs.existsSync(path.join(made.path, 'src', 'a.ts'))).toBe(true)
    expect(JSON.parse(await ok('worktree', 'list', '--json'))).toMatchObject([
      { branch: 'main', main: true },
      { branch: 'feature/x', main: false, dirty: 0 }
    ])
    expect(await ok('worktree', 'rm', 'feature/x', '--delete-branch')).toBe(`Removed ${made.path}\n`)
    expect(fs.existsSync(made.path)).toBe(false)
    expect(git('branch', '--list', 'feature/x')).toBe('')
    expect((await cosmo(['worktree', 'rm', 'nope'])).err).toBe('cosmo: no worktree `nope`\n')
  })
})

test('sparse checkout presets are saved, applied and taken off', async () => {
  repository()
  expect(await ok('sparse', 'save', 'Docs only', 'docs')).toMatch(/^Saved Docs only \(.+\): docs\n$/)
  await ok('sparse', 'apply', 'Docs only')
  expect(fs.existsSync('src/a.ts')).toBe(false)
  expect(await ok('sparse', 'show')).toBe('docs\n')
  // Where git may not run by itself the answer is not known.
  workspace_trust.setTrusted(place.root, false)
  expect(await cosmo(['sparse', 'show'])).toMatchObject({ code: 1, out: '' })
  workspace_trust.setTrusted(place.root, true)
  await ok('sparse', 'off')
  expect(fs.existsSync('src/a.ts')).toBe(true)
  await ok('sparse', 'delete', 'Docs only')
  expect((await cosmo(['sparse', 'apply', 'Docs only'])).err).toBe('cosmo: no preset Docs only\n')
})

test.skipIf(process.platform === 'win32')('in a workspace that is not trusted git runs only for what was asked', async () => {
  repository()
  workspace_trust.setTrusted(place.root, false)
  // A `git` that notes that it ran.
  const bin = path.join(place.config, 'bin')
  const calls = path.join(place.config, 'calls')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$1" >> '${calls}'\nPATH='${process.env.PATH}' exec git "$@"\n`, { mode: 0o755 })
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  expect(await ok('worktree', 'list')).toContain(place.root)
  expect(await ok('worktree', 'current')).toContain('branch: main')
  await ok('sparse', 'save', 'Docs', 'docs')
  await ok('sparse', 'list')
  expect((await cosmo(['sparse', 'show'])).err).toContain('not trusted')
  expect(fs.existsSync(calls)).toBe(false)

  await ok('sparse', 'apply', 'Docs')
  expect(fs.existsSync('src/a.ts')).toBe(false)
  await ok('sparse', 'off')
  const made = (await ok('worktree', 'create', 'x', '--setup', 'skip', '--json')).trim()
  await ok('worktree', 'rm', 'x', '--delete-branch')
  expect(fs.existsSync((JSON.parse(made) as { path: string }).path)).toBe(false)
  expect(fs.existsSync(calls)).toBe(true)
})

describe('MCP servers', () => {
  test('keep secret values in the keychain and only their names in the list', async () => {
    await ok('mcp', 'add', 'pg', '--env', 'TOKEN=s3cret', '--', 'npx', '-y', 'server', '--json')
    const all = JSON.parse(await ok('mcp', 'list', '--json')) as { id: string }[]
    // In memory while testing.
    const saved = (): Promise<string | null> => keychain.get(`mcp-server:${all[0]!.id}`)
    expect(all).toMatchObject([{ name: 'pg', transport: 'command', savedValues: ['TOKEN'], agentsOff: [] }])
    expect(await saved()).toContain('s3cret')
    expect(JSON.stringify(fs.readdirSync(place.config).map((name) => fs.readFileSync(path.join(place.config, name), 'utf8')))).not.toContain('s3cret')
    await ok('mcp', 'disable', 'pg', '--agent', 'codex')
    expect(await ok('mcp', 'list')).toMatch(/^pg +npx -y server --json {2}\(off for codex; saved: TOKEN\)\n$/)
    await ok('mcp', 'rm', 'pg')
    expect(await saved()).toBeNull()
  })

  test('take an address or a command, not both', async () => {
    await ok('mcp', 'add', 'docs', 'https://example.com/mcp')
    expect((await cosmo(['mcp', 'add', 'x', 'https://example.com', '--', 'npx'])).code).toBe(2)
    expect((await cosmo(['mcp', 'add', 'x'])).code).toBe(2)
    expect((await cosmo(['mcp', 'add', 'x', '--env', 'A', '--', 'npx'])).err).toContain('A: write the variable as KEY=VALUE')
    expect((await cosmo(['mcp', 'rm', 'nope'])).err).toContain('no MCP server named nope')
  })
})

describe('machines', () => {
  test('are saved, renamed, switched off and removed', async () => {
    const id = /as (\S+)\.\n$/.exec(await ok('machine', 'add', 'me@example.com', '--label', 'Box'))![1]!
    expect(await ok('machine', 'list')).toBe(`${id}\tBox\tme@example.com\n`)
    expect(await ok('machine', 'forward', 'Box', '3000', '--local', '4000')).toContain('localhost:4000 → Box:3000')
    expect((await cosmo(['machine', 'forward', 'Box', '70000'])).code).toBe(2)
    await ok('machine', 'disable', 'Box')
    expect((await cosmo(['--machine', 'Box', 'automation', 'list'])).err).toBe('cosmo: Box is disabled; `cosmo machine enable Box`\n')
    expect((await cosmo(['--machine', 'Nope', 'automation', 'list'])).err).toContain('no machine "Nope"')
    expect((await cosmo(['--machine', 'Box'])).code).toBe(2)
    await ok('machine', 'remove', 'Box')
    expect(await ok('machine', 'list')).toContain('No saved machines.')
    expect((await cosmo(['machine', 'add', 'host', '--wsl', 'Ubuntu'])).code).toBe(2)
  })

  test.skipIf(process.platform === 'win32')('a command line runs there with its words kept apart', async () => {
    const { MachineStore } = await import('../../src/core/remote')
    const { remoteCommand, routed } = await import('../../src/cmd/machine_route')
    await ok('machine', 'add', 'me@example.com', '--label', 'Box')
    const { machine, command } = routed(['send', '--machine=Box', 'all', "it's done", '--json'], MachineStore.user())
    expect(command).toEqual(['send', 'all', "it's done", '--json'])
    const { args } = remoteCommand(machine, command, false)
    expect(args).toContain('me@example.com')
    // Run here by a login shell of its own, which finds no other `cosmo` than this one.
    const bin = path.join(place.root, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'cosmo'), `#!/bin/sh\nprintf '%s|' "$@"\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'shell'), `#!/bin/sh\n[ "$1" = -lc ] && PATH='${bin}' exec /bin/sh -c "$2"\n`, { mode: 0o755 })
    const printed = execFileSync('/bin/sh', ['-c', args.at(-1)!], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', SHELL: path.join(bin, 'shell') } })
    expect(printed).toBe("send|all|it's done|--json|")
  })
})

test.skipIf(process.platform === 'win32')('without the app the ports are looked up here', async () => {
  const server = net.createServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  try {
    const { port } = server.address() as net.AddressInfo
    // This program works in the workspace's folder.
    expect(JSON.parse(await ok('ports', '--json'))).toMatchObject([{ port, address: '127.0.0.1', pid: process.pid }])
    expect(await ok('ports')).toMatch(new RegExp(`^ *${port}  127\\.0\\.0\\.1 +pid ${process.pid} `))
  } finally {
    server.close()
  }
  expect(await ok('ports')).toBe('No listening ports.\n')
})

test('what the cleanup rules would do is shown with the reason, and nothing is removed', async () => {
  repository()
  const { path: made } = JSON.parse(await ok('worktree', 'create', 'x', '--setup', 'skip', '--json')) as { path: string }
  const rows = JSON.parse(await ok('workspace', 'cleanup', '--json')) as { path: string; branch: string; evaluation: { action: string } }[]
  expect(rows.map((row) => [row.branch, row.evaluation.action]).sort()).toEqual([
    ['main', 'keep'],
    ['x', 'keep']
  ])
  expect(await ok('workspace', 'cleanup')).toMatch(/keep \(main checkout\)/)
  expect(await ok('workspace', 'cleanup', 'report')).toBe('No cleanup has run yet.\n')
  expect(fs.existsSync(made)).toBe(true)
})

test("why an agent's screen counts as blocked is told from a file", async () => {
  fs.writeFileSync('screen.txt', 'Do you want to proceed?\n 1. Yes\n 2. No\n')
  expect(await ok('agent', 'explain', '--file', 'screen.txt', '--agent', 'claude')).toContain('verdict: blocked\n')
  expect((await cosmo(['agent', 'explain', '--file', 'screen.txt'])).code).toBe(2)
  expect((await cosmo(['agent', 'explain', '--file', 'nope', '--agent', 'claude'])).err).toContain('cannot read nope')
})

test('how far back a search goes', async () => {
  const { sinceSecs } = await import('../../src/cmd/checks')
  expect(['7d', '24h', '30m', '2w', '3', ' 1D '].map(sinceSecs)).toEqual([604_800, 86_400, 1800, 1_209_600, 259_200, 86_400])
  expect(['', 'x', '-1', '1y'].map(sinceSecs)).toEqual([null, null, null, null])
})

test("the agents' reporting hooks are installed and taken away", async () => {
  expect((await cosmo(['integration', 'install', 'pi'])).err).toContain('install pi first')
  fs.mkdirSync(path.join(process.env.COSMO_HOME_DIR!, '.pi', 'agent'), { recursive: true })
  expect(await ok('integration', 'install', 'pi')).toMatch(/^wrote .*\n/)
  expect(JSON.parse(await ok('integration', 'status', 'pi', '--json'))).toMatchObject([{ status: 'installed' }])
  expect(await ok('integration', 'uninstall', 'pi')).toMatch(/^removed .*\n/)
  expect((await cosmo(['integration', 'install', 'nope'])).code).toBe(2)
})
