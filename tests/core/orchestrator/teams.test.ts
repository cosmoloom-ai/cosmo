import { describe, expect, it } from 'vitest'
import { commit, repo } from '../util/repo'
import { folder } from '../util/sandbox'
import { eventually, itemsOf, open, runOf, stateOf } from './bench'
import { configured, heard, resting, sent, spec } from './connected_bench'
import type { AppConfig } from '../../../src/core/config'
import type { Order, Orchestrator } from '../../../src/core/orchestrator'
import { ANYONE, Team } from '../../../src/core/teams'

const order = (task: string, more: Partial<Order> = {}): Order => ({ task, title: null, to: null, agent: null, model: null, effort: null, worktree: false, after: [], ...more })
const TEAM = Team.from({
  id: 'shop', name: 'Shop', at_once: 2, rounds: 2,
  members: [
    { role: 'server', does: 'The API.' },
    { role: 'pages', does: 'The screens.', seat: { agent: 'codex', model: 'default', effort: 'high' }, worktree: true },
    { role: 'review', does: 'Mistakes.', looks: true }
  ]
})
const withTeam = (config = configured()): AppConfig => Object.assign(config, { teams: [TEAM], project_context: false })
const argsOf = (o: Orchestrator, id: string): string => runOf(o, id).command.join(' ')

describe('a session with a team', () => {
  it('is told with its first message how to divide work, and among whom; the chat shows only what the user wrote', async () => {
    const o = await open(folder('ws'), withTeam())
    const lead = o.start(spec('claude_code', 'Build the shop', { team: 'shop' }))
    await resting(o, lead)
    const told = sent(o, 'Build the shop')
    expect(told).toMatch(/^Build the shop\n\n<how_to_work>\n[^]*<\/how_to_work>$/)
    expect(told).toContain('- server: The API.\n- pages (Codex): The screens.\n- review: Mistakes. Only looks.')
    expect(told).toContain('at most 2 times')
    expect(itemsOf(o, lead)[0]).toMatchObject({ type: 'user_message', text: 'Build the shop' })
    expect(o.run(lead)!.team).toBe('shop')
    // It is a page of rules in every conversation that has a team: it stays short.
    expect(told.length).toBeLessThan(2200)
  })

  it('is told once, again when the team changes, and when it is taken away', async () => {
    const o = await open(folder('ws'), withTeam())
    const lead = o.start(spec('claude_code', 'hello'))
    const say = async (text: string): Promise<string> => {
      o.sendToSession(lead, text)
      await eventually(() => sent(o, text)).not.toBe('')
      await resting(o, lead)
      return sent(o, text)
    }
    await resting(o, lead)
    expect(sent(o, 'hello')).toBe('hello')
    o.setTeam(lead, ANYONE)
    expect(await say('first')).toMatch(/^first\n\n<how_to_work>/)
    expect(await say('second')).toBe('second')
    o.setTeam(lead, 'shop')
    expect(await say('third')).toContain('- server: The API.')
    o.setTeam(lead, null)
    expect(await say('fourth')).toContain('do the work yourself')
    expect(await say('fifth')).toBe('fifth')
  })

  it('without a team, or with one that was deleted, hears nothing of all this', async () => {
    const o = await open(folder('ws'), withTeam())
    const [alone, gone] = [o.start(spec('claude_code', 'one task')), o.start(spec('claude_code', 'other task', { team: 'gone' }))]
    await resting(o, alone)
    await resting(o, gone)
    expect([sent(o, 'one task'), sent(o, 'other task')]).toEqual(['one task', 'other task'])
    expect(JSON.stringify(heard(o))).not.toContain('how_to_work')
  })
})

describe('work for a member', () => {
  it('goes to its agent as the team has it, with what it takes care of', async () => {
    const o = await open(folder('ws'), withTeam())
    const lead = o.start(spec('claude_code', 'Build the shop', { team: 'shop', seat: { agent: 'claude_code', model: 'default', effort: 'low', permission: 'auto' } }))
    await resting(o, lead)
    const [server, pages, review] = await Promise.all([o.delegate(lead, order('Cart API', { to: 'Server' })), o.delegate(lead, order('Cart page', { to: 'pages' })), o.delegate(lead, order('Look at it', { to: 'review', effort: 'high' }))])
    expect([server.agent, pages.agent, review.agent]).toEqual(['claude_code', 'codex', 'claude_code'])
    expect([server.role, pages.role, review.role]).toEqual(['server', 'pages', 'review'])
    expect([server, pages, review].map(({ id }) => o.run(id)!.effort)).toEqual(['low', 'high', 'high'])
    expect([server, pages, review].map(({ id }) => o.run(id)!.permission)).toEqual(['auto', 'auto', 'auto'])
    // There is no git here for the worktree that `pages` always has.
    expect(pages.folder).toBe(server.folder)
    await eventually(() => sent(o, 'Cart API')).toBe('Cart API\n\n<your_role name="server">\nThe API.\n</your_role>')
    await eventually(() => sent(o, 'Look at it')).toContain('Mistakes. Change no files.')
    expect(argsOf(o, review.id)).toContain('Edit,Write,NotebookEdit')
    expect(argsOf(o, server.id)).not.toContain('NotebookEdit')
    expect(itemsOf(o, server.id)[0]).toMatchObject({ type: 'user_message', text: 'Cart API' })
  })

  it('has a worktree of its own where the team says so', async () => {
    const root = repo()
    commit(root, 'shop', { 'a.txt': 'a' })
    const o = await open(root, withTeam())
    const lead = o.start(spec('claude_code', 'Build', { team: 'shop', placement: 'main' }))
    await resting(o, lead)
    const { id } = await o.delegate(lead, order('Cart page', { to: 'pages' }))
    await eventually(() => o.run(id)!.branch).toMatch(/^cosmo\//)
    expect(o.run(id)!.cwd).not.toBe(root)
  })

  it('is refused for someone who is not in the team, with who is', async () => {
    const o = await open(folder('ws'), withTeam())
    const [lead, alone] = [o.start(spec('claude_code', 'Build', { team: 'shop' })), o.start(spec('claude_code', 'Build alone'))]
    await expect(o.delegate(lead, order('x', { to: 'nobody' }))).rejects.toThrow('No `nobody` in this team. It has server, pages, review.')
    await expect(o.delegate(alone, order('x', { to: 'server' }))).rejects.toThrow('leave out `to`')
  })

  it('begins when there is a place: as many work at once as the team says', async () => {
    const o = await open(folder('ws'), withTeam())
    const lead = o.start(spec('claude_code', 'Build', { team: 'shop' }))
    await resting(o, lead)
    const parts = await Promise.all(['a', 'b', 'c'].map((name) => o.delegate(lead, order(`wait ${name}`, { title: name }))))
    await eventually(() => parts.map(({ id }) => stateOf(o, id))).toEqual(['working', 'working', 'queued'])
    await eventually(() => runOf(o, parts[0]!.id).proc.link?.inTurn).toBe(true)
    o.tellDelegated(lead, parts[0]!.id, 'go on')
    await eventually(() => stateOf(o, parts[2]!.id)).toBe('working')
  })
})

describe('teams in the settings', () => {
  it('read what is there, within what makes sense', () => {
    expect(Team.from({ id: 't', at_once: 99, rounds: -1, members: [{ role: '' }, { role: 'x' }] })).toEqual({
      id: 't', name: '', at_once: 8, rounds: 0, members: [{ role: 'x', does: '', seat: null, looks: false, worktree: false, max_tokens: 0 }]
    })
  })

  it('are found by their name', () => {
    expect([Team.named([TEAM], ' SHOP '), Team.named([TEAM], 'any')]).toEqual(['shop', ANYONE])
    expect(() => Team.named([TEAM], 'x')).toThrow('No team `x`. There is any, Shop.')
  })

  it('are kept with a session over a restart', async () => {
    const root = folder('ws')
    const o = await open(root, withTeam())
    const lead = o.start(spec('claude_code', 'Build', { team: 'shop' }))
    await resting(o, lead)
    const { told_how } = runOf(o, lead)
    await o.shutdown()

    const again = await open(root, withTeam())
    expect([again.run(lead)!.team, runOf(again, lead).told_how]).toEqual(['shop', told_how])
    expect(told_how).not.toBe('')
  })
})
