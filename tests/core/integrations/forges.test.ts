import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { folder } from '../util/sandbox'
import { connect, Connection, connections, disconnect, onChange, openRepo, parseRemote, setSource, source, verify, workspaceSlug, type Provider, type Repo, type Secrets } from '../../../src/core/integrations'
import { issueWorkspaceName } from '../../../src/core/integrations/names'
import { normalizeUrl } from '../../../src/core/integrations/urls'
import { FakeService } from './server'

class MemorySecrets implements Secrets {
  readonly saved = new Map<string, string>()
  get = async (slot: string): Promise<string | null> => this.saved.get(slot) ?? null
  set = async (slot: string, secret: string): Promise<void> => void this.saved.set(slot, secret)
  delete = async (slot: string): Promise<void> => void this.saved.delete(slot)
}

const conn = (provider: Provider, over: Partial<Connection> = {}): Connection => ({ ...Connection.default(provider), ...over })
const failure = (work: Promise<unknown>): Promise<any> => work.then(() => null, (e) => e)

let service: FakeService
let secrets: MemorySecrets
let config: string
beforeEach(async () => {
  config = folder('config')
  process.env.COSMO_CONFIG_DIR = config
  secrets = new MemorySecrets()
  service = await FakeService.start()
})
afterEach(() => service.stop())

/** Save a connection to the service on this machine, as Connect would. */
async function save(provider: Provider, over: Partial<Connection> = {}): Promise<Connection> {
  const file = path.join(config, 'integrations.json')
  const saved = conn(provider, { url: service.url, ...over })
  fs.writeFileSync(file, JSON.stringify({ connections: [...connections(), saved] }))
  await secrets.set(Connection.slot(saved), 'tok')
  return saved
}

describe('remotes', () => {
  const known = [
    conn('gitlab', { url: 'https://gitlab.example.com' }),
    conn('gitlab', { url: 'http://code.acme.io:8080/gitlab' }),
    conn('gitea', { url: 'https://git.acme.io:3000' }),
    conn('azure-devops', { url: 'https://ado.acme.io/tfs/DefaultCollection' }),
    conn('gitlab'),
    conn('jira', { url: 'https://jira.acme.io' })
  ]
  it.each<[string, string, string, string]>([
    ['git@github.com:acme/shop.git', 'github', 'https://github.com', 'acme/shop'],
    ['ssh://git@ssh.github.com:443/acme/shop.git', 'github', 'https://github.com', 'acme/shop'],
    ['https://gitlab.com/acme/platform/api.git', 'gitlab', 'https://gitlab.com', 'acme/platform/api'],
    ['ssh://git@altssh.gitlab.com:443/acme/api.git', 'gitlab', 'https://gitlab.com', 'acme/api'],
    ['ssh://git@gitlab.example.com:2222/team/app.git', 'gitlab', 'https://gitlab.example.com', 'team/app'],
    ['http://code.acme.io:8080/gitlab/a/b/c', 'gitlab', 'http://code.acme.io:8080/gitlab', 'a/b/c'],
    ['git@code.acme.io:a/b.git', 'gitlab', 'http://code.acme.io:8080/gitlab', 'a/b'],
    ['https://ann@bitbucket.org/acme/shop.git', 'bitbucket', 'https://bitbucket.org', 'acme/shop'],
    ['https://codeberg.org/ann/notes.git', 'gitea', 'https://codeberg.org', 'ann/notes'],
    ['git@git.acme.io:team/app.git', 'gitea', 'https://git.acme.io:3000', 'team/app'],
    ['https://acme@dev.azure.com/acme/Shop%20Web/_git/shop-api', 'azure-devops', 'https://dev.azure.com/acme', 'Shop Web/shop-api'],
    ['https://dev.azure.com/acme/_git/tools', 'azure-devops', 'https://dev.azure.com/acme', 'tools/tools'],
    ['git@ssh.dev.azure.com:v3/acme/Shop/shop-api', 'azure-devops', 'https://dev.azure.com/acme', 'Shop/shop-api'],
    ['acme@vs-ssh.visualstudio.com:v3/acme/Shop/api', 'azure-devops', 'https://dev.azure.com/acme', 'Shop/api'],
    ['https://acme.visualstudio.com/DefaultCollection/Shop/_git/api', 'azure-devops', 'https://dev.azure.com/acme', 'Shop/api'],
    ['https://ado.acme.io/tfs/DefaultCollection/Shop/_git/api', 'azure-devops', 'https://ado.acme.io/tfs/DefaultCollection', 'Shop/api']
  ])('%s', (url, forge, web, repo) => {
    expect(parseRemote(url, known)).toMatchObject({ forge, web, path: repo })
  })

  it.each(['/srv/git/repo.git', 'C:/repos/x', '../up/repo', 'https://gitlab.com/alone', 'git@evil-gitlab.example.com:a/b.git', 'https://gitea.evil.io/a/b', 'https://jira.acme.io/a/b'])('%s is no forge', (url) => {
    expect(parseRemote(url, known)).toBeNull()
  })

  it('gives the page of a repository', () => {
    expect(parseRemote('https://dev.azure.com/acme/Shop%20Web/_git/shop-api', [])!.url).toBe('https://dev.azure.com/acme/Shop%20Web/_git/shop-api')
    expect(parseRemote('git@gitlab.com:a/b.git', [])!.url).toBe('https://gitlab.com/a/b')
  })
})

describe('GitLab', () => {
  const open = async () => {
    await save('gitlab')
    return openRepo(parseRemote(`${service.url}/acme/shop.git`)!, config, secrets)
  }

  it('reviews with the jobs of their pipeline and what people said', async () => {
    const draft = { iid: 7, title: 'Draft: Add checkout', state: 'opened', draft: true, author: { username: 'ann' }, source_branch: 'checkout', target_branch: 'main', web_url: 'u7', updated_at: 't' }
    service.on('/merge_requests?state=opened', [draft, { iid: 6, title: 'Fix cart', state: 'opened' }])
    service.on('/merge_requests/7/notes', [{ body: 'LGTM', author: { username: 'bo' }, created_at: '3' }, { body: 'added 1 commit', system: true }, { body: 'Hm', author: { username: 'cy' }, created_at: '1' }])
    service.on('/merge_requests/7', { ...draft, description: 'Adds it', head_pipeline: { id: 99 } })
    service.on('/pipelines/99/jobs', [{ id: 12, name: 'test', stage: 'test', status: 'failed', web_url: 'j12' }, { id: 11, name: 'build', stage: 'build', status: 'success' }])
    service.on('/pipelines/99/bridges', [{ id: 13, name: 'deploy', stage: 'deploy', status: 'success', downstream_pipeline: { status: 'running', web_url: 'p100' } }])
    const { reviews } = await open()
    expect((await reviews!.list()).map((r) => [r.number, r.state])).toEqual([[7, 'draft'], [6, 'open']])
    expect(service.received[0]).toMatchObject({ url: expect.stringMatching(/^\/api\/v4\/projects\/acme\/shop\/merge_requests/), headers: { 'private-token': 'tok' } })
    const d = await reviews!.get(7)
    expect(d).toMatchObject({ body: 'Adds it', warning: null, notes: [{ body: 'Hm' }, { body: 'LGTM' }] })
    expect(d.checks.map((c) => [c.name, c.state, c.bridge, c.url])).toEqual([['build', 'pass', false, ''], ['test', 'fail', false, 'j12'], ['deploy', 'pending', true, 'p100']])
    // The latest notes are asked for: a long discussion has more than a page.
    expect(service.received.some((r) => r.url.includes('notes?sort=desc'))).toBe(true)
  })

  it('says that the checks could not be read instead of showing none', async () => {
    service.on('/merge_requests/7/notes', []).on('/merge_requests/7', { iid: 7, head_pipeline: { id: 99 } }).on('/pipelines/99', { message: 'CI is off' }, 403)
    const d = await (await open()).reviews!.get(7)
    expect(d.checks).toEqual([])
    expect(d.warning).toContain('CI is off')
  })

  it('issues, pipelines and logs', async () => {
    service.on('GET /issues?', [{ iid: 3, title: 'Crash', state: 'opened', author: { username: 'cy' }, labels: ['bug'], assignees: [{ id: 1, username: 'ann' }] }])
    service.on('/pipelines?', [{ id: 99, status: 'failed', ref: 'checkout', sha: 'abc' }]).on('/jobs/12/trace', Array.from({ length: 500 }, (_, i) => `line ${i}\r\n`).join('')).on('POST /notes', {}, 201)
    const { issues, pipelines } = await open()
    const page = await issues!.list('assigned')
    expect(page).toMatchObject({ next: null, issues: [{ id: '3', identifier: '#3', state: { phase: 'open' }, assignee: { name: 'ann' }, labels: ['bug'] }] })
    expect(service.received[0]!.query.get('scope')).toBe('assigned_to_me')
    expect((await issues!.list('open', { limit: 1, after: '2' })).next).toBe('3')
    expect((await pipelines!.list())[0]).toMatchObject({ id: 99, state: 'fail', reference: 'checkout' })
    const log = (await pipelines!.log(12)).split('\n')
    expect([log.length, log[0], log.at(-1)]).toEqual([400, 'line 100', 'line 499'])
    await issues!.comment('3', 'On it')
    expect(service.received.at(-1)).toMatchObject({ method: 'POST', url: '/api/v4/projects/acme/shop/issues/3/notes', json: { body: 'On it' } })
  })

  it('takes a draft out of draft by its present title, closes and reopens', async () => {
    service.on('GET /merge_requests/7', { title: 'Draft: [WIP] Add it (again)' }).on('PUT /merge_requests/7', {})
    const { reviews } = await open()
    await reviews!.markReady!(7)
    await reviews!.setOpen!(7, false)
    expect(service.received.filter((r) => r.method === 'PUT').map((r) => r.json)).toEqual([{ title: 'Add it (again)' }, { state_event: 'close' }])
  })
})

describe('pull requests elsewhere', () => {
  it('Bitbucket', async () => {
    const pull = { id: 4, title: 'Add search', state: 'OPEN', description: 'Search box', author: { display_name: 'Ann' }, source: { branch: { name: 'search' } }, destination: { branch: { name: 'main' } }, links: { html: { href: 'u4' } } }
    service.on('/pullrequests?state=OPEN', { values: [pull] }).on('/pullrequests/4/statuses', { values: [{ key: 'ci', name: 'Pipeline #8', state: 'FAILED', url: 'b8' }, { key: 'x', state: 'INPROGRESS' }] })
    service.on('POST /comments', {}, 201)
    service.on('/pullrequests/4/comments', { values: [{ content: { raw: 'Nice' }, user: { display_name: 'Bo' } }, { deleted: true }, { content: { raw: 'Hm' } }] }).on('/pullrequests/4', pull)
    const { open } = await import('../../../src/core/integrations/bitbucket')
    const { reviews } = open({ path: 'acme/shop' } as Repo, { conn: conn('bitbucket', { url: service.url, email: 'a@b.c' }), secret: 't' })
    expect(await reviews!.list()).toMatchObject([{ number: 4, source: 'search', target: 'main', url: 'u4', state: 'open' }])
    expect(service.received[0]).toMatchObject({ url: expect.stringMatching(/^\/2.0\/repositories\/acme\/shop\/pullrequests/), headers: { authorization: `Basic ${Buffer.from('a@b.c:t').toString('base64')}` } })
    expect(await reviews!.get(4)).toMatchObject({ body: 'Search box', checks: [{ name: 'Pipeline #8', state: 'fail' }, { name: 'x', state: 'pending' }], notes: [{ body: 'Hm' }, { body: 'Nice', author: 'Bo' }] })
    await reviews!.comment(4, 'ok')
    expect(service.received.at(-1)!.json).toEqual({ content: { raw: 'ok' } })
  })

  it('Azure DevOps Server, connected by its collection', async () => {
    await save('azure-devops', { url: `${service.url}/DefaultCollection` })
    const pull = { pullRequestId: 21, title: 'Retry', status: 'active', isDraft: true, createdBy: { displayName: 'Ann' }, sourceRefName: 'refs/heads/retry', targetRefName: 'refs/heads/main', creationDate: 't' }
    service.on('?searchCriteria.status=active', { value: [pull] }).on('/pullrequests/21/statuses', {
      value: [{ id: 2, state: 'succeeded', context: { genre: 'ci', name: 'build' } }, { id: 1, state: 'failed', context: { genre: 'ci', name: 'build' } }]
    })
    service.on('GET /pullrequests/21/threads', { value: [{ comments: [{ content: 'Policy', commentType: 'system' }, { content: 'Why?', author: { displayName: 'Bo' }, publishedDate: '2' }] }, { comments: [{ content: 'First', publishedDate: '1' }] }] })
    service.on('POST /threads', {}).on('/pullrequests/21', pull)
    const { reviews } = await openRepo(parseRemote(`${service.url}/DefaultCollection/Shop/_git/api`)!, config, secrets)
    expect(await reviews!.list()).toMatchObject([{ number: 21, state: 'draft', source: 'retry', target: 'main', url: `${service.url}/DefaultCollection/Shop/_git/api/pullrequest/21` }])
    expect(service.received[0]!.headers.authorization).toBe(`Basic ${Buffer.from(':tok').toString('base64')}`)
    // The last status of a name is the one that counts.
    expect(await reviews!.get(21)).toMatchObject({ checks: [{ name: 'ci/build', state: 'pass' }], notes: [{ body: 'First' }, { body: 'Why?' }] })
    await reviews!.comment(21, 'ok')
    expect(service.received.at(-1)!.json.comments[0].content).toBe('ok')
  })

  it('Gitea, all pages', async () => {
    const pull = (number: number, over = {}) => ({ number, title: `P${number}`, state: 'open', user: { login: 'ann' }, head: { ref: 'sync', sha: 's1' }, base: { ref: 'main' }, ...over })
    service.reply('/pulls?', ({ query }, res) => void res.end(JSON.stringify(query.get('page') === '1' ? Array.from({ length: 50 }, (_, i) => pull(i + 1)) : [pull(51, { title: 'WIP: sync' })])))
    service.on('/commits/s1/status', { statuses: [{ context: 'ci/woodpecker', status: 'failure' }] }).on('/issues/51/comments', [{ body: 'ok', user: { login: 'bo' } }]).on('/pulls/51', pull(51, { merged: true, state: 'closed' }))
    const { open } = await import('../../../src/core/integrations/gitea')
    const { reviews } = open({ web: service.url, path: 'ann/notes' } as Repo, { conn: conn('gitea', { url: service.url }), secret: ' tea ' })
    const list = await reviews!.list()
    expect([list.length, list.at(-1)!.state]).toEqual([51, 'draft'])
    expect(service.received[0]).toMatchObject({ url: expect.stringMatching(/^\/api\/v1\/repos\/ann\/notes\/pulls/) })
    expect(service.received[0]!.headers.authorization).toBe('token tea')
    expect(await reviews!.get(51)).toMatchObject({ review: { state: 'merged' }, checks: [{ name: 'ci/woodpecker', state: 'fail' }], notes: [{ author: 'bo' }] })
  })
})

describe('connections', () => {
  it('are checked, then saved without their secret, one per site', async () => {
    service.on('/api/v4/user', { username: 'ann' })
    const changes: number[] = []
    const off = onChange(() => changes.push(1))
    const cred = { conn: conn('gitlab', { url: service.url }), secret: ' glpat ' }
    expect((await connect(cred, secrets)).account).toBe('ann')
    await connect(cred, secrets)
    off()
    expect(changes).toHaveLength(2)
    expect(connections('gitlab')).toHaveLength(1)
    const text = fs.readFileSync(path.join(config, 'integrations.json'), 'utf8')
    expect(text).not.toContain('glpat')
    const slot = `gitlab:${new URL(service.url).host}`
    expect(secrets.saved.get(slot)).toBe('glpat')
    await disconnect(slot, secrets)
    expect([connections().length, secrets.saved.size]).toEqual([0, 0])
  })

  it('name the account each service gives', async () => {
    service.on('/2.0/user', { display_name: 'Ann Lee' }).on('/api/v1/user', { login: 'ann', full_name: '' }).on('/_apis/connectionData', { authenticatedUser: { providerDisplayName: 'Ann L' } })
    const account = async (provider: Provider) => (await verify({ conn: conn(provider, { url: service.url }), secret: 't' })).account
    expect([await account('bitbucket'), await account('gitea'), await account('azure-devops')]).toEqual(['Ann Lee', 'ann', 'Ann L'])
  })

  it('keep what a newer version saved', () => {
    const file = path.join(config, 'integrations.json')
    fs.writeFileSync(file, JSON.stringify({ connections: [{ provider: 'trello', url: 'x', board: 1 }], sources: {}, theme: 'x' }))
    expect(connections()).toEqual([])
    setSource('/w/shop', 'linear')
    expect(source('/w/shop')).toBe('linear')
    expect(source('/w/other')).toBeNull()
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ connections: [{ provider: 'trello', board: 1 }], theme: 'x' })
  })

  it('never lend their token to another host', async () => {
    const repo = (forge: Repo['forge'], host: string): Repo => ({ forge, host, web: `https://${host}`, path: 'a/b', url: '' })
    await save('bitbucket', { url: '' })
    await save('azure-devops', { url: '' })
    for (const [forge, host] of [['bitbucket', 'bitbucket.evil.io'], ['azure-devops', 'dev.azure.com.evil.io'], ['github', 'github.com']] as const) {
      expect(await failure(openRepo(repo(forge, host), config, secrets)), host).toMatchObject({ kind: 'not_connected' })
    }
    expect((await openRepo(repo('bitbucket', 'bitbucket.org'), config, secrets)).reviews).not.toBeNull()
  })

  it('are needed before anything is asked, also of a server that would answer anybody', async () => {
    const host = new URL(service.url).host
    for (const forge of ['gitea', 'gitlab'] as const) expect(await failure(openRepo({ forge, host, web: service.url, path: 'a/b', url: '' }, config, secrets)), forge).toMatchObject({ kind: 'not_connected' })
    expect(service.received).toEqual([])
  })

  it('say when the keychain cannot be read, not that nothing is connected', async () => {
    await save('gitlab')
    secrets.get = async () => Promise.reject(new Error('the keychain is locked'))
    expect(await failure(openRepo(parseRemote(`${service.url}/a/b`)!, config, secrets))).toMatchObject({ kind: 'tool', message: 'the keychain is locked' })
  })
})

it('normalises addresses', () => {
  const cases: [string, string | null][] = [
    ['Example.atlassian.net/', 'https://example.atlassian.net'],
    ['http://jira.local:8080/jira/', 'http://jira.local:8080/jira'],
    ['ftp://x', null],
    ['  ', null],
    ['not a host', null]
  ]
  for (const [url, expected] of cases) expect(normalizeUrl(url), url).toBe(expected)
})

it('makes worktree names', () => {
  expect(workspaceSlug("Fix: the Login page's bug!")).toBe('fix-the-login-pages-bug')
  expect(workspaceSlug('Çalışan ürün, İyi ÉLAN')).toBe('calisan-urun-iyi-elan')
  expect(issueWorkspaceName('ENG-123', 'ENG-123 Fix login')).toBe('eng-123-fix-login')
  expect(issueWorkspaceName('ENG-1', 'ENG-1')).toBe('eng-1')
  expect(issueWorkspaceName('A-1', 'word '.repeat(30)).length).toBeLessThanOrEqual(48)
})
