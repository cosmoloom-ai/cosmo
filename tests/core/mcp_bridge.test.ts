import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Draft, McpStore, vault } from '../../src/core/mcp'
import { run } from '../../src/core/mcp/bridge'
import { useTemp } from './util/temp'

const { at } = useTemp()
const server = (script: string): Draft => ({ name: 'pg', kind: { kind: 'command', command: process.execPath, args: ['-e', script], env: [['PGPASSWORD', 'hunter2']] } })

let store: McpStore
beforeEach(() => {
  store = McpStore.at(at('config'))
})
afterEach(() => vi.restoreAllMocks())

it.runIf(process.platform !== 'win32')('the process becomes the server, with the saved values over its environment', async () => {
  const becomes = vi.spyOn(process as Required<typeof process>, 'execve').mockImplementation(() => {
    throw new Error('replaced')
  })
  const { id } = await store.add(server('0'))
  await expect(run(store, id)).rejects.toThrow('replaced')
  const [program, args, env] = becomes.mock.calls[0]!
  expect([program, args]).toEqual([process.execPath, [process.execPath, '-e', '0']])
  expect(env).toMatchObject({ PGPASSWORD: 'hunter2', PATH: process.env.PATH })
})

it.runIf(process.platform === 'win32')('runs the server with the saved values, and ends as it does', async () => {
  const { id } = await store.add(server('process.exit(process.env.PGPASSWORD === "hunter2" ? 7 : 1)'))
  expect(await run(store, id)).toBe(7)
})

it('says why a server cannot start', async () => {
  const { id } = await store.add(server('0'))
  await vault.delete_(id)
  await expect(run(store, id)).rejects.toThrow('the value of PGPASSWORD for pg is no longer in the keychain')
  await expect(run(store, 'mcp-gone')).rejects.toThrow('no MCP server mcp-gone any more')
  const url = await store.add(Draft.http('web', 'https://x.example/mcp'))
  await expect(run(store, url.id)).rejects.toThrow('not a command')
  const missing = await store.add(Draft.command('none', 'no-such-program-here', []))
  await expect(run(store, missing.id)).rejects.toThrow("no-such-program-here isn't installed")
})
