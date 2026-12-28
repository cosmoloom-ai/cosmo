import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folder } from '../core/util/sandbox'
import { FakeService } from '../core/integrations/server'
import { setTrusted } from '../../src/core/config/workspace_trust'
import { connect, Connection, connections, disconnect, setSource } from '../../src/core/integrations'
import { userAsked } from '../../src/core/git'
import { Forges, splitId } from '../../src/main/git/forge'
import { placesOf, repositoryOf } from '../../src/main/git/places'
import { openSource } from '../../src/main/git/services'

const git = (dir: string, ...args: string[]): void => void execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
function repo(remote: string | null, dir = folder('repo')): string {
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  if (remote) git(dir, 'remote', 'add', 'origin', remote)
  setTrusted(dir, true)
  return dir
}
const kindOf = (work: Promise<unknown>): Promise<unknown> => work.then(() => 'fine', (error) => (error as { kind?: string }).kind)
const ALL = { filter: '', group: null, search: '', limit: 50 }

let service: FakeService
beforeEach(async () => {
  process.env.COSMO_CONFIG_DIR = folder('config')
  service = await FakeService.start()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const conn of connections()) await disconnect(Connection.slot(conn))
  service.stop()
})

const USER = { username: 'ada', id: 5 }
/** Signed in to a GitLab at the stand-in, with `api` on it. */
async function gitlab(): Promise<string> {
  service.on('GET /user', USER)
  await connect({ conn: { ...Connection.default('gitlab'), url: service.url }, secret: 'glpat' })
  return repo(`${service.url}/acme/shop.git`)
}
const MERGE = { iid: 7, title: 'Gift cards', state: 'opened', draft: true, author: { username: 'grace' }, source_branch: 'gift', target_branch: 'main', web_url: 'https://gl/mr/7', updated_at: '2026-12-20T10:00:00Z', description: 'Sells them.', head_pipeline: { id: 90 } }
const PIPELINE = { id: 90, ref: 'gift', sha: '0123456789ab', source: 'push', status: 'failed', web_url: 'https://gl/p/90', updated_at: '2026-12-20T10:00:00Z' }

describe('the places of a project', () => {
  it('are its repositories with what their forges have, and the trackers', async () => {
    const root = folder('several')
    repo('git@github.com:acme/api.git', path.join(root, 'api'))
    repo('git@bitbucket.org:acme/web.git', path.join(root, 'web'))
    setTrusted(root, true)
    const { repositories, issues, issuesFrom } = await placesOf(root)
    expect(repositories.map(({ repository, service, path, has }) => [repository, service, path, has.length])).toEqual([['api', 'github', 'acme/api', 3], ['web', 'bitbucket', 'acme/web', 1]])
    expect(issues.map(({ id }) => id)).toEqual(['api/github', 'api/projects', 'linear', 'jira'])
    expect(issuesFrom).toBe('api/github')
    // Also of a checkout elsewhere, as a task has it.
    for (const cwd of [path.join(root, 'web'), path.join(folder('task'), 'web')]) expect(await repositoryOf(root, cwd)).toBe('web')
    setSource(root, 'api/projects')
    expect((await placesOf(root)).issuesFrom).toBe('api/projects')
  })

  it('names every site of a tracker, and keeps a choice that was made before there were several', async () => {
    const root = repo('git@gitlab.com:acme/shop.git')
    setSource(root, 'jira')
    expect(await placesOf(root)).toMatchObject({ issuesFrom: 'jira', repositories: [{ repository: '', service: 'gitlab', closed: false }] })
    service.on('/myself', { displayName: 'Ada', name: 'ada' })
    await connect({ conn: { ...Connection.default('jira'), url: service.url, server: true }, secret: 'pat' })
    const { issuesFrom, issues } = await placesOf(root)
    const [slot] = connections('jira').map(Connection.slot)
    expect(issuesFrom).toBe(slot)
    expect(issues.at(-1)).toMatchObject({ id: slot, source: slot, name: 'Jira' })
    // A site may have a port: the id of an issue still comes apart.
    expect(splitId(`${slot}:SHOP-7`)).toEqual([slot, 'SHOP-7'])
  })

  it('says which host nobody knows', async () => {
    expect((await placesOf(repo('git@code.acme.io:acme/shop.git'))).repositories).toMatchObject([{ service: 'github', host: 'code.acme.io', path: '' }])
    expect((await placesOf(repo(null))).repositories).toMatchObject([{ service: 'github', host: '', path: '' }])
  })

  it('are there without the program git, so that a page can say what is missing and the trackers still work', async () => {
    const root = repo(null)
    vi.stubEnv('PATH', folder('empty'))
    const { repositories, issues } = await placesOf(root)
    expect([repositories.length, issues.map(({ id }) => id)]).toEqual([1, ['github', 'linear', 'jira']])
    expect(await kindOf(openSource(root, 'github'))).toBe('not_started')
  })
})

describe('a repository on GitLab', () => {
  it('asks nothing before somebody signed in', async () => {
    const root = repo('git@gitlab.com:acme/shop.git')
    expect(await kindOf(openSource(root, 'gitlab'))).toBe('not_connected')
    expect(await kindOf(openSource(root, 'jira'))).toBe('not_connected')
    expect(service.received).toEqual([])
  })

  it('shows its merge requests with checks and comments', async () => {
    const root = await gitlab()
    service.on('GET /merge_requests/7/notes', [{ author: { username: 'linus' }, body: 'Why?', created_at: '2026-12-20T10:00:00Z', system: false }])
    service.on('GET /merge_requests/7', MERGE).on('GET /merge_requests?', [MERGE])
    service.on('GET /pipelines/90/jobs', [{ id: 501, name: 'test', stage: 'check', status: 'failed', web_url: 'https://gl/j/501' }]).on('GET /pipelines/90/bridges', []).on('/jobs/501/trace', 'Expected 12, got 0')
    service.on('PUT /merge_requests/7', {}).on('POST /merge_requests/7/notes', {})
    const forges = new Forges(openSource)
    const { pulls, runs, issues } = await forges.open(root, 'gitlab')
    expect(runs && issues).toBeTruthy()
    expect(await pulls!.list('open')).toMatchObject([{ id: 'gitlab:7', name: '!7', state: 'draft', branch: 'gift', into: 'main', author: 'grace' }])
    const page = await pulls!.get('7')
    expect(page).toMatchObject({ body: 'Sells them.', checks: [{ name: 'check · test', state: 'failed', job: 'gitlab:501' }], talk: [{ kind: 'said', author: 'linus', body: 'Why?' }], layers: null })
    // What GitLab has no way to do from here is not there.
    expect([pulls!.files, pulls!.review, pulls!.merge, pulls!.stack]).toEqual([undefined, undefined, undefined, undefined])
    await pulls!.markReady!('7')
    await pulls!.setOpen!('7', false)
    expect(service.received.filter(({ method }) => method === 'PUT').map(({ json }) => json)).toEqual([{ title: 'Gift cards' }, { state_event: 'close' }])
    const fix = await pulls!.checksBrief!('7')
    expect(fix.branch).toBe('gift')
    expect(fix.prompt('/there')).toContain('Expected 12, got 0')
    expect((await pulls!.brief('7')).text).toBe('GitLab merge request !7: Gift cards\nhttps://gl/mr/7\nBranch: gift\n\nSells them.')
  })

  it('shows its pipelines, and hands one that failed to an agent', async () => {
    const root = await gitlab()
    service.on('GET /pipelines?', [PIPELINE])
    service.on('GET /pipelines/90/jobs', [{ id: 501, name: 'test', stage: 'check', status: 'failed', web_url: 'https://gl/j/501' }])
    service.on('GET /pipelines/90/bridges', [{ id: 502, name: 'deploy', stage: 'ship', status: 'success', downstream_pipeline: { status: 'success', web_url: 'https://gl/p/91' } }]).on('/jobs/501/trace', 'boom')
    const { runs } = await openSource(root, 'gitlab')
    expect(await runs!.list()).toMatchObject([{ id: 'gitlab:90', state: 'failed', branch: 'gift', workflow: '01234567' }])
    const { jobs } = await runs!.get('90')
    expect(jobs.map(({ id, state, link }) => [id, state, link])).toEqual([['gitlab:501', 'failed', null], ['gitlab:502', 'passed', 'https://gl/p/91']])
    expect(runs!.rerun).toBeUndefined()
    const { prompt, branch } = await runs!.brief!('90')
    expect(branch).toBe('gift')
    expect(prompt('/x')).toMatch(/check · test[\s\S]*boom/)
  })
})

describe('a tracker', () => {
  const ISSUE = { key: 'SHOP-7', fields: { summary: 'Cart is empty', status: { id: '3', name: 'In review', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, issuetype: { name: 'Bug' }, project: { key: 'SHOP', name: 'Shop' }, labels: ['cart'], reporter: { displayName: 'Grace' }, description: 'Sign in first.', updated: '2026-12-20T10:00:00.000+0000' } }
  async function jira(): Promise<string> {
    service.on('/myself', { displayName: 'Ada', name: 'ada' })
    await connect({ conn: { ...Connection.default('jira'), url: service.url, server: true }, secret: 'pat' })
    return connections('jira').map(Connection.slot)[0]!
  }

  it('lists, reads and changes its issues', async () => {
    const slot = await jira()
    const rows = Array.from({ length: 50 }, (_, i) => ({ ...ISSUE, key: `SHOP-${i + 1}` }))
    service.reply('GET /search', (req, res) => {
      const from = Number(req.query.get('startAt') ?? 0)
      res.end(JSON.stringify({ startAt: from, total: 130, issues: rows }))
    })
    service.on('GET /transitions', { transitions: [{ id: '31', name: 'Finish', to: { name: 'Done' } }] }).on('GET /priority', [{ name: 'High' }, { name: 'Low' }]).on('GET /issue/SHOP-7', ISSUE)
    service.on('POST /transitions', {}).on('PUT /issue/SHOP-7', {})
    const { issues, pulls } = await userAsked(() => openSource(folder(), slot))
    expect(pulls).toBeUndefined()
    const list = await issues!.list(ALL)
    expect(list).toMatchObject({ more: true, can: ['search', 'groups', 'create'], filters: ['assigned', 'reported', 'all', 'done'] })
    expect(list.rows[6]).toMatchObject({ id: `${slot}:SHOP-7`, name: 'SHOP-7', open: true, status: 'In review', priority: 'High', author: 'Grace' })
    // "Load more" asks for the next page, too.
    expect((await issues!.list({ ...ALL, limit: 100 })).rows).toHaveLength(100)
    const page = await issues!.get('SHOP-7')
    expect(page).toMatchObject({ type: 'Bug', group: 'Shop', states: [{ id: '31', name: 'Finish → Done' }], priorities: [{ id: 'High' }, { id: 'Low' }], work: { name: 'shop-7-cart-is-empty', branch: 'shop-7-cart-is-empty' } })
    await issues!.update!('SHOP-7', { state: '31', assignee: '@me', priority: 'Low' })
    expect(service.received.filter(({ method }) => method !== 'GET').map(({ json }) => json)).toEqual([{ name: 'ada' }, { fields: { priority: { name: 'Low' } } }, { transition: { id: '31' } }])
    const { text, url } = await issues!.brief('SHOP-7')
    expect(text).toContain('Work on Jira issue SHOP-7: Cart is empty')
    expect(url).toBe(`${service.url}/browse/SHOP-7`)
  })

  it('creates one, and searches with its own words', async () => {
    const slot = await jira()
    service.on('GET /project', [{ key: 'SHOP', name: 'Shop' }]).on('issuetypes', { values: [{ name: 'Task' }, { name: 'Sub-task', subtask: true }, { name: 'Bug' }] }).on('POST /issue', { key: 'SHOP-8' })
    service.reply('GET /search', (req, res) => {
      const bad = req.query.get('jql')!.startsWith('nothing =')
      res.writeHead(bad ? 400 : 200).end(JSON.stringify(bad ? { errorMessages: ["Field 'nothing' does not exist"] } : { issues: [ISSUE], startAt: 0, total: 1 }))
    })
    const { issues } = await openSource(folder(), slot)
    expect(await issues!.groups!()).toEqual([{ id: 'SHOP', key: 'SHOP', name: 'Shop' }])
    expect(await issues!.types!('SHOP')).toEqual(['Task', 'Bug'])
    expect(await issues!.create!({ group: 'SHOP', title: 'Sell records', body: '', type: 'Bug' })).toEqual({ id: `${slot}:SHOP-8`, name: 'SHOP-8' })
    expect(service.received.at(-1)!.json.fields).toMatchObject({ project: { key: 'SHOP' }, summary: 'Sell records', issuetype: { name: 'Bug' } })
    const found = await issues!.list({ ...ALL, search: 'nothing = 1' })
    expect(found.rows).toHaveLength(1)
    expect(found.note).toContain('does not exist')
  })
})
