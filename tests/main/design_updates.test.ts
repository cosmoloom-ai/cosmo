import { folder, program, read, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import { setTrusted } from '../../src/core/config/workspace_trust'
import { undoOf } from '../../src/core/design_updates'
import { Workspace } from '../../src/core/workspace'
import type { Message } from '../../src/shared/app'
import { DesignUpdates } from '../../src/main/design_updates'
import type { Messages } from '../../src/main/messages'
import type { Sessions } from '../../src/main/sessions'
import type { Settings } from '../../src/main/settings'

vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))

const CONTRACT = 'openapi: 3.1.0\ninfo: { title: Shop, version: 1.0.0 }\npaths:\n  /orders:\n    get:\n      operationId: listOrders\n      responses: { "200": { description: ok } }\n'
const ANSWER = `<<<<<<< contracts/shop.yaml
    get:
      operationId: listOrders
=======
    get:
      operationId: listOrders
      summary: All orders
>>>>>>>`

let root = ''
let ws: Workspace
let told: Message[]
let runs: { state: string; cwd: string }[]
let heard: (event: { root: string; id: string }) => void
let updates: DesignUpdates
/** Every request the agent got. */
const asked = (): string[] => (fs.existsSync(path.join(root, '../asked')) ? fs.readdirSync(path.join(root, '../asked')).sort().map((file) => read(path.join(root, '../asked', file))) : [])

/** An agent that keeps what it is asked and answers. */
function answers(text: string, code = 0): void {
  const command = program('claude-updates', `if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
const dir = path.join(process.cwd(), '../asked')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, String(fs.readdirSync(dir).length).padStart(3, '0')), args.join(' ') + '\\n' + fs.readFileSync(0, 'utf8'))
${code === 0 ? `console.log(${JSON.stringify(text)})` : `console.error(${JSON.stringify(text)}); process.exit(${code})`}`)
  config.providers = [{ ...AppConfig.providerMut(config, 'claude_code'), command }]
}
let config: AppConfig

beforeEach(async () => {
  root = path.join(folder('updates'), 'shop')
  fs.mkdirSync(root)
  setTrusted(root, true)
  config = Object.assign(AppConfig.default(), { default_agent: 'claude_code', default_agent_chosen: true })
  answers(ANSWER)
  write(path.join(root, 'contracts/shop.yaml'), CONTRACT)
  write(path.join(root, 'src/orders.ts'), 'export const listOrders = () => []\n')
  ws = Workspace.open(root)
  root = ws.root
  told = []
  runs = []
  updates = new DesignUpdates(
    { get: () => config } as unknown as Settings, { of: () => ({ runs: () => runs }), on: (_name: string, listener: typeof heard) => (heard = listener) } as unknown as Sessions,
    { tell: (message: Message) => void told.push(message) } as unknown as Messages, { quiet: 30, apart: 0 }
  )
  await updates.open(ws)
})
afterEach(() => updates.close(root))

/** As the watcher tells it. */
function edit(file: string, text: string): void {
  write(path.join(root, file), text)
  ws.events.bump('git', [file])
}
const contract = (): string => read(path.join(root, 'contracts/shop.yaml'))
const NEW = "export const listOrders = () => []\napp.get('/orders', listOrders)\n"
const rest = (): Promise<unknown> => new Promise((done) => setTimeout(done, 400))

it('does nothing while it is off, which it is at first', async () => {
  expect(updates.choices(root)).toEqual({ diagrams: false, screens: false, contracts: false, can: true })
  edit('src/orders.ts', NEW)
  await rest()
  expect(asked()).toEqual([])
  expect(fs.existsSync(ws.store.path('worktrees/code-seen.git'))).toBe(false)
})

it('brings a contract up to date after the code changed, says so, and does not go round in circles', async () => {
  await updates.choose(root, 'contracts', true)
  edit('src/orders.ts', NEW)
  await vi.waitFor(() => expect(contract()).toContain('summary: All orders'), 5000)
  await vi.waitFor(() => expect(told).toMatchObject([{ detail: 'Shop', tone: 'ok', on: { root, page: { place: 'design', view: 'contracts', item: 'contracts/shop.yaml' } } }]))
  expect(undoOf(ws.store, 'contracts/shop.yaml', contract())).toBe(CONTRACT)
  const [request] = asked()
  expect(request).toMatch(/^-p .*--model sonnet .*--tools Read,Grep,Glob/)
  expect(request).toContain("+app.get('/orders', listOrders)")
  ws.events.bump('git', ['contracts/shop.yaml'])
  edit('src/orders.ts', `${NEW}// a comment about orders\n`)
  await rest()
  expect(asked()).toHaveLength(1)
})

it('waits until no agent is in the middle of a turn in the folder; one in a worktree does not hold it up', async () => {
  await updates.choose(root, 'contracts', true)
  runs = [{ state: 'working', cwd: root }, { state: 'working', cwd: path.join(ws.store.worktreesDir(), 'a') }]
  edit('src/orders.ts', NEW)
  await rest()
  expect(asked()).toEqual([])
  runs[0]!.state = 'idle'
  heard({ root, id: 'a' })
  await vi.waitFor(() => expect(contract()).toContain('summary'), 5000)
})

it('counts from the moment it was turned on, and forgets when it is turned off', async () => {
  edit('src/orders.ts', NEW)
  await updates.choose(root, 'contracts', true)
  await rest()
  expect(asked()).toEqual([])
  await updates.choose(root, 'contracts', false)
  edit('src/orders.ts', "app.post('/orders', add)\n")
  await rest()
  await updates.choose(root, 'contracts', true)
  await rest()
  expect(asked()).toEqual([])
})

it('tells once when the agent fails, and asks again about all of it after the next change', async () => {
  answers('Not logged in', 1)
  await updates.choose(root, 'contracts', true)
  edit('src/orders.ts', NEW)
  await vi.waitFor(() => expect(told).toMatchObject([{ tone: 'err' }]), 5000)
  expect(told[0]!.detail).toContain('Not logged in')
  edit('src/orders.ts', `${NEW}app.post('/orders', add)\n`)
  await vi.waitFor(() => expect(asked()).toHaveLength(2), 5000)
  await rest()
  expect(told).toHaveLength(1)
  answers(ANSWER)
  edit('src/other.ts', "app.get('/stock', stock)\n")
  await vi.waitFor(() => expect(contract()).toContain('summary'), 5000)
  expect(asked().at(-1)).toContain("+app.post('/orders', add)")
})

it('leaves a project alone that the user does not trust', async () => {
  await updates.choose(root, 'contracts', true)
  setTrusted(root, false)
  expect(updates.choices(root).can).toBe(false)
  edit('src/orders.ts', NEW)
  await rest()
  expect(asked()).toEqual([])
  await expect(updates.choose(root, 'screens', true)).rejects.toThrow(/\S/)
})
