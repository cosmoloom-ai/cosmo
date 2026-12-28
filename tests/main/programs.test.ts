import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { attribute, type Listener } from '../../src/core/ports'
import { type Process, ProcessTable } from '../../src/core/process_table'
import { type Running, startedIn } from '../../src/main/programs'

const shop = path.join(os.tmpdir(), 'shop')
const tree = path.join(shop, '.cosmo', 'worktrees', 'cart')

const program = (pid: number, ppid: number): Process => ({ pid, ppid, pgid: 0, tpgid: 0, name: 'node', started: pid, cpu: 0, memory: 0 })
const listener = (pid: number, command: string, cwd: string | null = null): Listener => ({ port: 3000 + pid, address: '127.0.0.1', pid, process: 'node', command, cwd })
const terminal = (pid: number, cwd: string): Running => ({ owner: { kind: 'terminal', root: shop, id: `${pid}`, title: '', n: 1, agent: null, status: null }, pid, cwd, parent: null })

it('a server whose folder the system does not tell belongs to that of the terminal it was started in (P21)', () => {
  // Terminal 10 > npm 11 > node 12; terminal 20 > node 21; 30 was started elsewhere.
  const table = new ProcessTable([program(10, 1), program(11, 10), program(12, 11), program(20, 1), program(21, 20), program(30, 1)])
  const found = [listener(12, 'node server.js'), listener(21, `node ${path.join(shop, 'server.js')}`), listener(30, 'node server.js')]
  const started = startedIn([terminal(10, tree), terminal(20, tree)], found, table)
  expect([...started]).toEqual([[12, tree], [21, tree]])
  // What its command names counts more: it may serve another folder than the one it was started in.
  expect(attribute(found, [shop, tree], started).map(({ pid, owner, matched }) => [pid, owner, matched])).toEqual([[12, tree, 'started'], [21, shop, 'command']])
  // Where the system tells it, nothing is guessed.
  expect(startedIn([terminal(10, tree)], [listener(12, 'node server.js', '/elsewhere')], table).size).toBe(0)
})
