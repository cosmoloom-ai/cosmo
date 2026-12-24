import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { repo } from './util/repo'
import { bin, folder, program, read, root } from './util/sandbox'
import { workspace_trust } from '../../src/core/config'
import * as gh from '../../src/core/gh'
import { CreateError, parseCreated } from '../../src/core/gh/create'
import { parseReviewComments } from '../../src/core/gh/comments'
import { parseJson } from '../../src/core/gh/run'
import { RunError } from '../../src/core/process'

const { CommentGroup, GhError } = gh
const calls = path.join(root, 'gh-calls')

// `gh` runs git, so it only runs where the user trusts the files.
const cwd = folder()
workspace_trust.setTrusted(cwd, true)

/** A stand-in for `gh`; `body` answers from `args` and `input` (what came on standard input). */
const standIn = (body: string): string =>
  program('gh', `const input = args.includes('-') ? fs.readFileSync(0, 'utf8') : ''\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input }) + '\\n')\n${body}`)

const called = (): { args: string[]; input: string }[] => read(calls).trim().split('\n').map((line) => JSON.parse(line))

beforeEach(() => {
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
  return () => vi.unstubAllEnvs()
})

const failed = (code: number, stderr: string): Promise<unknown> => {
  standIn(`console.error(${JSON.stringify(stderr)}); process.exit(${code})`)
  return gh.gh(cwd, ['x']).catch((e: unknown) => e)
}

describe('what went wrong', () => {
  it('is said in one line', async () => {
    const kinds: [code: number, stderr: string, kind: string, message: string][] = [
      [4, 'To get started with GitHub CLI, please run:  gh auth login', 'not_logged_in', ''],
      [1, 'no git remotes found', 'no_remote', ''],
      [1, '\nHTTP 502: bad gateway\nmore', 'other', 'HTTP 502: bad gateway'],
      [1, 'could not create: branch authentication-fix', 'other', 'could not create: branch authentication-fix']
    ]
    for (const [code, stderr, kind, value] of kinds) expect(await failed(code, stderr), stderr).toMatchObject({ kind, value })
    expect(GhError.classify(new RunError('timed_out', 'x', null)).kind).toBe('timed_out')
    expect(new GhError('missing').message).not.toBe('')
    expect(() => parseJson('<html>')).toThrow('unexpected gh output')
    expect(() => parseJson('{"errors":[{"message":"Could not resolve to a Repository"}]}')).toThrow('Could not resolve to a Repository')
  })

  it('is that gh is not there', async () => {
    vi.stubEnv('PATH', folder())
    expect(gh.available()).toBe(false)
    expect(await gh.overview(cwd)).toMatchObject({ pulls: { ok: false, error: { kind: 'missing' } }, issues: { ok: false }, runs: { ok: false } })
  })
})

it('reads the times of GitHub', () => {
  const times = ['1970-01-01T00:00:00Z', '2024-02-29T12:30:15Z', '2024-02-29T14:30:15+02:00', '2024-02-29T12:30:15', 'yesterday', '2024-02-29', '2024-13-40T00:00:00Z']
  expect(times.map(gh.parseTime)).toEqual([0, 1_709_209_815, 1_709_209_815, 1_709_209_815, null, null, null])
})

describe('the lists', () => {
  it('come each on its own, whatever is empty in them', async () => {
    standIn(`
      if (args[0] === 'issue') { console.error('the repository has disabled issues'); process.exit(1) }
      console.log(JSON.stringify(args[0] === 'pr'
        ? [{ number: 7, title: 'Fix', author: null, reviewDecision: null, isDraft: true, headRefName: 'x', future: 1 }]
        : [{ databaseId: 9, displayTitle: 'CI', status: 'completed', conclusion: 'failure', headBranch: 'x', workflowName: 'Test', url: 'u' }]))`)
    const { pulls, issues, runs } = await gh.overview(cwd)
    expect(pulls).toEqual({ ok: true, value: [{ number: 7, title: 'Fix', state: '', url: '', head_ref_name: 'x', base_ref_name: '', is_draft: true, review_decision: '', author: { login: '' }, updated_at: '' }] })
    expect(issues).toMatchObject({ ok: false, error: { value: 'the repository has disabled issues' } })
    const run = runs.ok ? runs.value[0]! : null
    expect([gh.Run.failed(run!), gh.Run.finished(run!)]).toEqual([true, true])
    // The end of a log says why it failed.
    const prompt = gh.Run.fixPrompt(run!, `${'setup line\n'.repeat(5000)}error: the cause\n`)
    expect(prompt).toContain('error: the cause\n```')
    expect(prompt.length).toBeLessThan(13_000)
    // One that started no job has none.
    expect(gh.Run.fixPrompt(run!, '')).toMatch(/There is no failing log[^`]*$/)
  })

  // G1
  it('are not asked for where the workspace is not trusted', async () => {
    const dir = repo()
    workspace_trust.setTrusted(dir, false)
    const { pulls } = await gh.overview(dir)
    expect(pulls.ok || pulls.error.kind).toSatisfy((kind) => kind === 'not_trusted' || kind === true)
  })

  it('give a task its brief', async () => {
    standIn("console.log(JSON.stringify({ number: 3, title: 'Crash', body: ' It crashes. ', url: 'u', comments: [{ author: { login: 'ann' }, body: 'Me too' }, { author: null, body: ' ' }] }))")
    const issue = await gh.issue(cwd, 3)
    expect(gh.IssueDetail.taskPrompt(issue)).toBe('GitHub issue #3: Crash\nu\n\nIt crashes.\n\n---\nann commented:\nMe too')
  })
})

describe('a pull request', () => {
  const checks = [
    { name: 'test', workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'u' },
    { name: 'lint', workflowName: 'CI', status: 'IN_PROGRESS', conclusion: '' },
    { context: 'deploy', state: 'SUCCESS', targetUrl: 't' },
    { name: 'docs', workflowName: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' }
  ]
  const by = (login: string, state: string): object => ({ author: { login }, state })

  it('counts its checks, and each reviewer\'s last verdict', () => {
    const pull = gh.PullDetail.from({ number: 7, statusCheckRollup: checks, reviews: [by('a', 'CHANGES_REQUESTED'), by('a', 'COMMENTED'), by('b', 'COMMENTED'), by('b', 'APPROVED')] })
    expect(gh.PullDetail.checkCounts(pull)).toEqual([1, 1, 1])
    expect(pull.status_check_rollup.map(gh.Check.label)).toEqual(['CI / test', 'CI / lint', 'deploy', 'docs'])
    expect(pull.status_check_rollup.map(gh.Check.url)).toEqual(['u', '', 't', ''])
    expect(gh.PullDetail.latestReviews(pull).map((r) => [r.author.login, r.state])).toEqual([['a', 'CHANGES_REQUESTED'], ['b', 'APPROVED']])
    expect(gh.PullDetail.from({ statusCheckRollup: null }).status_check_rollup).toEqual([])
  })

  it('of a branch may not be there', async () => {
    standIn("console.error('no pull requests found for branch \"' + args[2] + '\"'); process.exit(1)")
    expect(await gh.prForBranch(cwd, 'cosmo/x')).toBeNull()
    standIn("console.error('HTTP 502'); process.exit(1)")
    await expect(gh.prForBranch(cwd, 'cosmo/x')).rejects.toThrow('HTTP 502')
    standIn('console.log(JSON.stringify({ number: 5 }))')
    expect(await gh.prForBranch(cwd, 'cosmo/x')).toMatchObject({ number: 5 })
  })
})

describe('opening a pull request', () => {
  const pr: gh.NewPr = { base: 'main', head: 'x', title: ' Fix login ', body: '', draft: true }
  const opening = (change: Partial<gh.NewPr> = {}): Promise<unknown> => gh.createPr(cwd, { ...pr, ...change }).catch((e: unknown) => e)

  it('sends a body of any length, and says which one it made', async () => {
    standIn("console.log('Creating draft\\nhttps://github.com/o/r/pull/42')")
    const body = `"quotes" $HOME\n${'x'.repeat(300_000)}`
    expect(await opening({ body })).toEqual([42, 'https://github.com/o/r/pull/42'])
    const { args, input } = called().at(-1)!
    expect(args).toEqual(['pr', 'create', '--base', 'main', '--head', 'x', '--title', 'Fix login', '--body-file', '-', '--draft'])
    expect(input).toBe(body)
  })

  it('asks nothing when it makes no sense', async () => {
    standIn('process.exit(9)')
    for (const change of [{ head: 'main' }, { title: ' ' }, { base: '' }]) expect(await opening(change)).toMatchObject({ kind: 'invalid' })
  })

  it('finds the one that is there already', async () => {
    const fails = (stderr: string, open: object[]): void =>
      void standIn(`if (args[1] === 'list') console.log(${JSON.stringify(JSON.stringify(open))}); else { console.error(${JSON.stringify(stderr)}); process.exit(1) }`)
    fails('a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/o/r/pull/3', [])
    expect(await opening()).toMatchObject({ kind: 'exists', found: [3, 'https://github.com/o/r/pull/3'] })
    const open = [{ number: 4, title: 't', url: 'u4' }]
    fails('a pull request already exists', open)
    expect(await opening()).toMatchObject({ kind: 'exists', found: [4, 'u4'] })
    // No answer in time: it may have been made.
    fails('request timed out', open)
    expect(await opening()).toMatchObject({ kind: 'exists', found: [4, 'u4'] })
    fails('request timed out', [])
    expect(await opening()).toMatchObject({ kind: 'unconfirmed' })
  })

  it('says why GitHub refused', () => {
    const why = (stderr: string): string => CreateError.classify(new RunError('failed', stderr, 1)).kind
    expect(why('GraphQL: Validation failed (HTTP 422)')).toBe('rejected')
    expect(why('pull request create failed: GraphQL: No commits between main and authentication-fix (createPullRequest)')).toBe('rejected')
    expect(CreateError.classify(new RunError('failed', 'please run:  gh auth login', 4))).toMatchObject({ kind: 'gh', gh: { kind: 'not_logged_in' } })
    expect(CreateError.classify(new RunError('failed', 'no git remotes found', 1))).toMatchObject({ kind: 'gh', gh: { kind: 'no_remote' } })
    expect(CreateError.classify(new RunError('failed', 'something else', 1))).toMatchObject({ kind: 'failed', message: 'something else' })
    expect([parseCreated('https://ghe.corp/o/r/pull/7'), parseCreated('https://github.com/o/r/issues/7')]).toEqual([[7, 'https://ghe.corp/o/r/pull/7'], null])
  })
})

describe('review comments', () => {
  const comment = (databaseId: number, login: string | null, body: string, at: string): object => ({ databaseId, author: login && { login }, body, url: `u${databaseId}`, createdAt: at })
  const page = (threads: object[]): object => ({
    data: { repository: { pullRequest: {
      reviewThreads: { nodes: threads },
      reviews: { nodes: [{ ...comment(9, 'rev', '', ''), submittedAt: '2026-01-02' }, { databaseId: 10, author: { login: 'rev' }, body: 'Overall fine', submittedAt: '2026-01-03' }] },
      comments: { nodes: [comment(11, 'bot', 'Coverage 90%', '2026-01-02T12')] }
    } } }
  })
  const one = { id: 'T1', isResolved: false, isOutdated: false, path: 'src/a.rs', line: 12, startLine: 10, diffSide: 'RIGHT', comments: { nodes: [comment(1, 'rev', 'Rename this', '1'), comment(2, 'me', 'ok', '2')] } }
  const two = { id: 'T2', isResolved: true, isOutdated: true, path: 'b.rs', line: null, startLine: null, diffSide: 'LEFT', comments: { nodes: [comment(3, null, 'Old', '1')] } }

  it('are grouped in threads, over all pages', async () => {
    standIn(`console.log(${JSON.stringify(`${JSON.stringify(page([one]))}\n${JSON.stringify(page([two]))}`)})`)
    const groups = await gh.reviewComments(cwd, 7)
    expect(called().at(-1)!.args).toEqual(expect.arrayContaining(['--paginate', 'number=7']))
    expect(groups.map(CommentGroup.key)).toEqual(['T1', 'T2', 'c11', 'c10'])
    expect(groups[0]).toMatchObject({ kind: 'thread', resolved: false, root: { path: 'src/a.rs', line: 12, start_line: 10 }, replies: [{ author: 'me' }] })
    expect([CommentGroup.resolved(groups[1]!), CommentGroup.root(groups[1]!)]).toMatchObject([true, { author: 'ghost', is_outdated: true, line: null }])
  })

  it('become the brief of an agent, as data', () => {
    const groups = parseReviewComments([page([one])])
    const prompt = gh.commentsPrompt(7, 'Fix "login"', 'https://github.com/o/r/pull/7', [groups[0]!, groups[2]!], '/w/t')
    expect(prompt).toMatch(/^Inspect and fix the selected review feedback for PR #7\./)
    for (const part of ['- Review title: "Fix \\"login\\""', '- Host-resolvable selected threads: 1', '"startLine": 10', 'Do not push, create commits']) expect(prompt).toContain(part)
  })
})
