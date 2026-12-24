import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, repo, write } from '../util/repo'
import { folder } from '../util/sandbox'
import { addAgent, type Agent, eventually, itemsOf, open, runOf, settle, stateOf } from './bench'
import { configured, heard, resting, sent, spec } from './connected_bench'
import { AppConfig } from '../../../src/core/config'
import { knowledge } from '../../../src/core/knowledge'
import type { Order, Orchestrator } from '../../../src/core/orchestrator'
import { shortCache } from '../../../src/core/session/claude'

const order = (task: string, more: Partial<Order> = {}): Order => ({ task, title: null, to: null, agent: null, model: null, effort: null, worktree: false, after: [], ...more })
const helperOf = (o: Orchestrator, parent: Agent, title: string): Agent => addAgent(o, { parent: parent.id, title, owes: true, state: 'working' })
function answers({ writes, says }: Agent, text: string): void {
  writes({ kind: 'upsert', key: `a${text.length}`, item: { type: 'agent_text', text } })
  says({ kind: 'turn_ended' })
}

/** It hears what is said from now on at once. */
const inTurn = (o: Orchestrator, id: string) => eventually(() => runOf(o, id).proc.link?.inTurn).toBe(true)

const SHOP = {
  'src/cart.ts': "import { price } from './price'\nexport class Cart {\n  total(): number {\n    return price()\n  }\n}\n",
  'src/price.ts': 'export function price(): number {\n  return 1\n}\n',
  'src/mail.ts': 'export function sendMail(): void {}\n'
}
function shop(): string {
  const root = repo()
  commit(root, 'shop', SHOP)
  return root
}

describe('work that follows other work', () => {
  it('waits for it, and begins with its answer', async () => {
    const o = await open(folder('ws'), configured())
    const lead = o.start(spec('claude_code', 'hello'))
    await resting(o, lead)
    const cart = await o.delegate(lead, order('wait for it', { title: 'Cart' }))
    const { id, after, state } = await o.delegate(lead, order('Test the cart', { after: ['cart'] }))
    expect([state, after]).toEqual(['queued', ['Cart']])
    expect(o.waitsToBegin(id)).toEqual(['Cart'])
    await inTurn(o, cart.id)
    o.tick()
    await settle()
    expect(runOf(o, id).proc.launched).toBe(false)
    // Whoever asks waits for both.
    await eventually(() => o.run(lead)!.waiting_for).toEqual(['Cart', 'Test the cart'])
    o.tellDelegated(lead, cart.id, 'go on')
    await eventually(() => sent(o, 'Test the cart')).toBe('Test the cart\n\nWhat this builds on is done:\n<cosmo from="Cart" kind="done">\nalso go on\n</cosmo>')
    // In the chat there is the task and nothing of Cosmo's.
    expect(itemsOf(o, id)[0]).toMatchObject({ type: 'user_message', text: 'Test the cart' })
  })

  it('does not begin when that failed, and says why', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const cart = helperOf(o, lead, 'Cart')
    const tests = await o.delegate(lead.id, order('Tests', { after: [cart.id] }))
    const docs = await o.delegate(lead.id, order('Docs', { after: ['Tests'] }))
    o.stop(cart.id)
    lead.says({ kind: 'turn_ended' })
    await eventually(() => [tests, docs].map(({ id }) => stateOf(o, id))).toEqual(['failed', 'failed'])
    await eventually(() => lead.screen.typed).toHaveLength(1)
    expect(lead.screen.typed[0]).toContain('Not started: it builds on "Cart"')
    expect(lead.screen.typed[0]).toContain('Not started: it builds on "Tests"')
  })

  it('names only work of the same session', async () => {
    const o = await open()
    const [lead, other] = [addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' })]
    const cart = helperOf(o, other, 'Cart')
    await expect(o.delegate(lead.id, order('Tests', { after: [cart.id] }))).rejects.toThrow('There is none')
    expect(o.delegated(lead.id)).toEqual([])
  })

  it('in a branch of its own goes on from the branch of what it follows', async () => {
    const o = await open(shop(), configured())
    const lead = o.start(spec('claude_code', 'hello'))
    await resting(o, lead)
    const first = await o.delegate(lead, order('wait for it', { title: 'Cart', worktree: true }))
    const second = await o.delegate(lead, order('Tests of the cart', { title: 'Tests', worktree: true, after: ['Cart'] }))
    await inTurn(o, first.id)
    const { cwd, branch } = o.run(first.id)!
    commit(cwd, 'totals', { 'src/total.ts': 'export const total = 1\n' })
    o.tellDelegated(lead, first.id, 'go on')
    await eventually(() => o.run(second.id)!.branch).toMatch(/^cosmo\/tests/)
    expect(git(o.run(second.id)!.cwd, 'log', '-1', '--format=%s')).toBe('totals')
    await eventually(() => sent(o, 'Tests of the cart')).toContain(`Its work is in the branch ${branch}, in ${cwd}`)
    expect(sent(o, 'Tests of the cart')).toContain('Files it changed: src/total.ts (+1 −0)')
  })
})

describe('what an agent is told', () => {
  it('of the project: the files its work is about, not in the chat', async () => {
    const root = shop()
    const o = await open(root, configured())
    const id = o.start(spec('claude_code', 'Let the total of the Cart include tax'))
    await resting(o, id)
    const said = sent(o, 'Let the total')
    expect(said).toContain('<project_context>')
    expect(said).toContain('src/cart.ts (6 lines)\n  2-6 export class Cart\n  3-5 Cart: total(): number')
    expect(said).not.toContain('mail.ts')
    expect(itemsOf(o, id)[0]).toMatchObject({ type: 'user_message', text: 'Let the total of the Cart include tax' })
    // Once: what is said later goes as it is.
    o.sendToSession(id, 'and round the total of the Cart')
    await eventually(() => sent(o, 'and round')).toBe('and round the total of the Cart')
  })

  it('nothing when the user turned it off, for a command, or when there is little to go by', async () => {
    const config = configured()
    const o = await open(shop(), config)
    for (const text of ['/compact the Cart and its total', 'total the Cart']) await resting(o, o.start(spec('claude_code', text)))
    config.project_context = false
    await resting(o, o.start(spec('claude_code', 'Let the total of the Cart include tax')))
    expect(JSON.stringify(heard(o))).not.toContain('project_context')
  })

  it('by one that works for it: which files it changed', async () => {
    const o = await open()
    const lead = addAgent(o, { state: 'working' })
    const cart = helperOf(o, lead, 'Cart')
    cart.writes({ kind: 'upsert', key: 'd', item: { type: 'diff', file: path.join(o.workspace.root, 'src/cart.ts'), hunks: [] } })
    answers(cart, 'It adds up.')
    lead.says({ kind: 'turn_ended' })
    await eventually(() => lead.screen.typed).toEqual([`<cosmo from="Cart" id="${cart.id}" kind="done">\nIt adds up.\n\nFiles it changed: src/cart.ts\n</cosmo>`])
  })
})

describe('what was done', () => {
  it('is known to later sessions, with its files', async () => {
    const o = await open(shop())
    const lead = addAgent(o, { state: 'working' })
    const cart = helperOf(o, lead, 'Totals')
    write(o.workspace.root, { 'src/cart.ts': 'export class Cart {}\n' })
    cart.writes({ kind: 'upsert', key: 'd', item: { type: 'diff', file: path.join(o.workspace.root, 'src/cart.ts'), hunks: [] } })
    answers(cart, 'The totals include tax.')
    const { root } = o.workspace
    await expect.poll(() => knowledge.lookUp(root, root, 'tax of the totals'), { timeout: 10_000 }).toContain('Done earlier: Totals\n  The totals include tax.\n  (files: src/cart.ts)')
    // One that changed nothing leaves nothing.
    answers(helperOf(o, lead, 'Question'), 'Tax is a percentage of totals.')
    await settle()
    expect(await knowledge.lookUp(root, root, 'percentage')).not.toContain('Question')
  })
})

describe('the checks an agent ran', () => {
  it('are known to later sessions, without a model', async () => {
    const o = await open(shop())
    const { root } = o.workspace
    const { writes, says } = addAgent(o, { state: 'working' })
    const ran = (id: string, input: string, output: string, ok: boolean): void => writes(
      { kind: 'upsert', key: `tool:${id}`, item: { type: 'tool_call', id, name: 'Bash', input, output: null, status: 'running' } },
      { kind: 'tool_result', id, output, ok }
    )
    ran('1', `cd ${root} && npx tsc --noEmit`, 'src/cart.ts(2,1): error TS2304: Cannot find name.', false)
    ran('2', 'npm test 2>&1 | tail -5', '\u2139 pass 4\n\u2139 fail 0', true)
    ran('3', 'npm run dev', 'listening', true)
    says({ kind: 'turn_ended' })
    await expect.poll(() => knowledge.checks(root, root), { timeout: 10_000 }).toMatchObject([
      { command: 'npm test', ok: true, counts: '4 passed' }, { command: 'npx tsc --noEmit', ok: false, failures: 'src/cart.ts(2,1): error TS2304: Cannot find name.' }
    ])
  })
})

describe('the start of Claude', () => {
  const argsOf = (o: Orchestrator): string[] => heard(o).find(({ started }) => started).started
  it('leaves out the tools that do nothing here; one that was handed work has fewer still', async () => {
    const o = await open(folder('ws'), configured())
    const lead = o.start(spec('claude_code', 'hello'))
    await resting(o, lead)
    await resting(o, (await o.delegate(lead, order('add it up'))).id)
    const [own, helper] = heard(o).flatMap(({ started }) => (started ? [started.find((arg: string) => arg.startsWith('--disallowedTools='))] : []))
    expect(own).toBe('--disallowedTools=Workflow,ScheduleWakeup,ReportFindings,SavePlugin')
    expect(helper).toContain(',Agent,')
  })

  it('keeps what was said for five minutes when it was handed work, else as long as Claude likes', async () => {
    const o = await open(folder('ws'), configured())
    const lead = o.start(spec('claude_code', 'hello'))
    await resting(o, lead)
    await resting(o, (await o.delegate(lead, order('add it up'))).id)
    expect(heard(o).flatMap(({ started, cache }) => (started ? [cache] : []))).toEqual([null, '5m'])
  })

  it('leaves the time to the user who chose one', () => {
    const home = folder('claude-home')
    expect(shortCache([], home)).toEqual([['CLAUDE_CODE_PROMPT_CACHE_TTL', '5m']])
    expect(shortCache([['ENABLE_PROMPT_CACHING_1H', '1']], home)).toEqual([])
    write(home, { 'settings.json': '{"promptCacheTtl":"1h"}' })
    expect(shortCache([], home)).toEqual([])
  })

  it.each([
    ['the user turned it off', (config: ReturnType<typeof configured>) => void (config.lean_start = false)],
    ['the user chose the tools', (config: ReturnType<typeof configured>) => void (AppConfig.providerMut(config, 'claude_code').extra_args = ['--disallowedTools', 'WebSearch'])]
  ])('but not when %s', async (_, change) => {
    const config = configured()
    change(config)
    const o = await open(folder('ws'), config)
    await resting(o, o.start(spec('claude_code', 'hello')))
    expect(argsOf(o).some((arg) => arg.startsWith('--disallowedTools='))).toBe(false)
  })
})
