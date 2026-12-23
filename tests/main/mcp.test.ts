import { bin, home, program, read, root, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { McpStore, vault } from '../../src/core/mcp'
import { detect } from '../../src/core/providers'
import type { App } from '../../src/main/app'
import { mcpFeature } from '../../src/main/features/mcp'
import { Settings } from '../../src/main/settings'
import type { Live } from '../../src/shared/ipc'

const app = { agents: { on: () => () => {} }, settings: new Settings(), workspaces: { all: () => [], on: () => () => {} } } as unknown as App
const { call, live } = mcpFeature(app)
const claude = path.join(home, '.claude.json')

/** What a view gets first. */
const first = <K, T>(source: Live<K, T>, key: K): Promise<T> => new Promise((done, fail) => {
  source.open(key, (update) => ('set' in update ? done(update.set as T) : fail(new Error(JSON.stringify(update)))))
})
const server = async () => (await first(live.list, 'all')).servers[0]!

beforeAll(() => {
  process.env.PATH = [bin, ...(process.platform === 'win32' ? [`${process.env.SystemRoot}\\System32`] : ['/usr/bin', '/bin'])].join(path.delimiter)
  program('greets', `process.stdin.on('data', (line) => { console.log('starting'); console.log(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(line).id, result: { serverInfo: { name: process.env.WHO } } })) })`)
  program('hangs', `require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); fs.writeFileSync(${JSON.stringify(path.join(root, 'pid'))}, String(process.pid)); process.stdin.on('data', () => console.log(JSON.stringify({ id: 1, error: { message: 'too old' } })))`)
})
beforeEach(() => {
  fs.rmSync(McpStore.user().file(), { force: true })
  fs.rmSync(claude, { force: true })
})

test('values of servers never go to the window, neither of the list nor of an agent’s own file', async () => {
  write(claude, JSON.stringify({ mcpServers: { wiki: { command: 'wiki', env: { TOKEN: 'first-secret' } } } }))
  const [row] = (await first(live.found, '')).agents
  expect(row).toMatchObject({ title: 'Wiki', line: 'wiki', agents: ['Claude Code'], leaves: ['Claude Code'] })
  await call.copyFound(row!.key)
  await call.addText('claude mcp add --transport http api https://api.example.com/mcp --header "Authorization: Bearer second-secret"')
  const sent = JSON.stringify([await first(live.list, 'all'), await first(live.found, '')])
  expect(sent).toContain('Authorization')
  expect(sent).not.toMatch(/first-secret|second-secret/)
  expect(read(McpStore.user().file())).not.toMatch(/first-secret|second-secret/)
})

test('the switches are for the agents on this computer', async () => {
  const there = vi.spyOn(detect, 'installed').mockImplementation((kind) => ['codex', 'kimi', 'aider'].includes(kind))
  expect((await first(live.list, 'all')).agents).toEqual([{ key: 'codex', name: 'Codex' }, { key: 'kimi', name: expect.stringContaining('Kimi') as string }])
  there.mockRestore()
})

test('a saved value is of its server, not of its name (P6)', async () => {
  const [id] = await call.addText('WHO=one greets')
  await call.save(id!, 'renamed', 'greets --again', [['WHO', '']])
  expect((await vault.get(id!)).env).toEqual({ WHO: 'one' })
  // Another one that takes the old name gets nothing of it.
  const [other] = await call.addText('greets')
  expect((await vault.get(other!)).env).toEqual({})
  await call.remove(id!)
  expect((await vault.get(id!)).env).toEqual({})
})

test('a keychain that fails once is no server without a token (P6)', async () => {
  const [id] = await call.addText('WHO=one greets')
  const broken = vi.spyOn(vault, 'get').mockRejectedValueOnce(new Error('the keychain is locked'))
  expect(await call.check(id!)).toEqual({ state: 'failed', why: 'the keychain is locked' })
  broken.mockRestore()
  expect(await call.check(id!)).toEqual({ state: 'works', says: 'one' })
  expect((await server()).values).toEqual(['WHO'])
})

test('a check ends what it started, and says why it failed', async () => {
  const [id] = await call.addText('hangs')
  expect(await call.check(id!)).toEqual({ state: 'failed', why: 'too old' })
  const pid = Number(read(path.join(root, 'pid')))
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
  const [gone] = await call.addText('not-on-this-computer --x')
  expect((await call.check(gone!)).state).toBe('failed')
  expect((await first(live.list, 'all')).servers.find((one) => one.id === gone)).toMatchObject({ missing: true })
})
