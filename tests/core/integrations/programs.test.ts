import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bin, program, read, root, write } from '../util/sandbox'
import { git, repo, tempDir } from '../util/repo'
import { workspace_trust } from '../../../src/core/config'
import { NotTrusted } from '../../../src/core/git_trust'
import { connect, Connection, detect, openRepo, parseRemote, remoteUrl } from '../../../src/core/integrations'
import * as projects from '../../../src/core/integrations/gh_projects'
import * as process_ from '../../../src/core/process'

vi.mock('../../../src/core/process', async (original) => {
  const real = await original<typeof process_>()
  return { ...real, run: vi.fn(real.run) }
})
const runs = vi.mocked(process_.run)

const log = path.join(root, 'calls.log')
const calls = (): string[][] => read(log).trim().split('\n').map((line) => JSON.parse(line))
/** A stand-in that writes down its arguments and input, and answers with what `answers` holds for the first text they contain. */
const standIn = (name: string, answers: Record<string, unknown>): string =>
  program(
    name,
    `const stdin = args.includes('--input') ? fs.readFileSync(0, 'utf8') : ''
     fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([...args, stdin]) + '\\n')
     const answers = ${JSON.stringify(answers)}
     const key = Object.keys(answers).find((k) => (args.join(' ') + stdin).includes(k))
     if (key === undefined) { process.stderr.write('no answer for ' + args.join(' ')); process.exit(1) }
     const answer = answers[key]
     if (answer.fails) { process.stderr.write(answer.fails); process.exit(1) }
     process.stdout.write(typeof answer === 'string' ? answer : JSON.stringify(answer))`
  )

process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
beforeEach(() => {
  runs.mockClear()
  write(log, '')
})

describe('the forge of a checkout', () => {
  it('is read from its origin, else its first remote', async () => {
    const dir = repo()
    expect(await detect(dir)).toBeNull()
    git(dir, 'remote', 'add', 'fork', 'git@gitlab.com:me/app.git')
    expect(await detect(dir)).toMatchObject({ forge: 'gitlab', path: 'me/app' })
    git(dir, 'remote', 'add', 'origin', 'https://bitbucket.org/acme/app.git')
    expect(await detect(dir)).toMatchObject({ forge: 'bitbucket', path: 'acme/app' })
    const noCheckout = tempDir()
    workspace_trust.setTrusted(noCheckout, true)
    expect(await remoteUrl(noCheckout)).toBeNull()
  })

  it('is not read by git in a folder the user does not trust', async () => {
    const dir = repo()
    workspace_trust.setTrusted(dir, false)
    await expect(detect(dir)).rejects.toThrow(NotTrusted)
  })
})

describe('gitlab through glab', () => {
  const gitlab = parseRemote('git@gitlab.com:acme/app.git')!

  it('signs the calls, and never waits for ever', async () => {
    standIn('glab', { 'GET user': { username: 'me' }, 'issues?': [{ iid: 7, title: 'Broken', state: 'opened' }], trace: `${'old\n'.repeat(500)}end` })
    expect(await connect({ conn: { ...Connection.default('gitlab'), auth: 'cli' }, secret: '' })).toMatchObject({ account: 'me' })
    const service = await openRepo(gitlab, repo())
    expect((await service.issues!.list('open')).issues).toMatchObject([{ title: 'Broken' }])
    const trace = await service.pipelines!.log(3)
    expect(trace.split('\n')).toHaveLength(400)
    expect(trace).toMatch(/end$/)
    expect(calls()[1]!.slice(0, 5)).toEqual(['api', '--hostname', 'gitlab.com', '-X', 'GET'])
    const options = runs.mock.calls.filter(([name]) => name === 'glab').map(([, , o]) => o!)
    expect(options).toHaveLength(3)
    for (const o of options) expect(o).toMatchObject({ limit: 20_000, env: { GLAB_NO_PROMPT: '1' } })
  })

  it('git has a time limit too', async () => {
    await detect(repo())
    expect(runs.mock.calls).toEqual([['git', expect.anything(), expect.objectContaining({ limit: 10_000 })]])
  })
})

describe('github projects', () => {
  const project = { id: 'P1', number: 4, title: 'Roadmap', url: 'u', closed: false, owner: { login: 'acme' } }
  const page = (nodes: object[], next: string | null): object => ({
    data: {
      node: {
        ...project,
        field: { id: 'F', name: 'Status', options: [{ id: 'todo', name: 'Todo', color: 'GRAY' }, { id: 'done', name: 'Done', color: 'GREEN' }] },
        items: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes }
      }
    }
  })
  const card = (id: string, type: string, optionId: string | null, content: object | null): object => ({ id, type, fieldValueByName: optionId && { optionId }, content })
  const checkout = (): string => {
    const dir = repo()
    git(dir, 'remote', 'add', 'origin', 'https://github.com/acme/app.git')
    return dir
  }

  it('are listed once, the open ones first', async () => {
    standIn('gh', {
      projectsV2: { data: { viewer: { projectsV2: { nodes: [{ ...project, id: 'P0', closed: true }, project] } }, repository: { projectsV2: { nodes: [project] } } } }
    })
    expect((await projects.projects(checkout())).map((p) => [p.id, p.owner, p.closed])).toEqual([['P1', 'acme', false], ['P0', 'acme', true]])
  })

  it('have a column for each status, over all pages', async () => {
    const issue = { title: 'A', number: 1, url: 'u', state: 'OPEN', repository: { nameWithOwner: 'acme/app' } }
    standIn('gh', {
      CURSOR: page([card('c3', 'DRAFT_ISSUE', null, { title: 'Idea' }), card('c4', 'REDACTED', null, null), card('c5', 'ISSUE', 'removed', { ...issue, title: 'E' })], null),
      'node(id': page([card('c1', 'ISSUE', 'todo', issue), card('c2', 'PULL_REQUEST', 'done', { ...issue, title: 'B', state: 'MERGED', isDraft: true })], 'CURSOR')
    })
    const board = await projects.board(checkout(), 'P1')
    expect([board.cards.length, board.more, board.project.title]).toEqual([5, false, 'Roadmap'])
    const columns = projects.Board.columns(board)
    expect(columns.map((c) => [c.status?.name ?? null, c.cards.map((x) => x.title)])).toEqual([['Todo', ['A']], ['Done', ['B']], [null, ['Idea', 'E']]])
    expect(projects.Board.columns(board, 'acme/app').at(-1)!.cards.map((c) => c.title)).toEqual(['E'])
    expect(projects.Board.repos(board)).toEqual(['acme/app'])
  })

  it('say how to allow reading them', async () => {
    standIn('gh', { projectsV2: { fails: "gh: Your token has not been granted the required scopes: ['read:project']" } })
    await expect(projects.projects(checkout())).rejects.toThrow('gh auth refresh')
  })

  it('move a card, or take its status away', async () => {
    standIn('gh', { ProjectV2ItemField: { data: {} } })
    const dir = checkout()
    await projects.moveCard(dir, 'P1', 'c1', 'F', 'done')
    await projects.moveCard(dir, 'P1', 'c1', 'F', null)
    const [set, clear] = calls().filter((args) => args[0] === 'api').map((args) => args.join(' '))
    expect(set).toContain('updateProjectV2ItemFieldValue')
    expect(set).toContain('"option":"done"')
    expect(clear).toContain('clearProjectV2ItemFieldValue')
  })
})
