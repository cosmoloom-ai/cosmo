import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bin, folder, program, read, root } from './util/sandbox'
import { workspace_trust } from '../../src/core/config'
import * as actions from '../../src/core/gh_actions'
import { parsePrFiles } from '../../src/core/gh_actions/files'
import { parseStack, parseStacks } from '../../src/core/gh_actions/stacks'
import { parseTimeline } from '../../src/core/gh_actions/timeline'

const { MergeOptions, Stack } = actions
const calls = path.join(root, 'gh-calls')

// `gh` runs git, so it only runs where the user trusts the files.
const cwd = folder()
workspace_trust.setTrusted(cwd, true)

const standIn = (body: string): string =>
  program('gh', `const input = args.includes('-') ? fs.readFileSync(0, 'utf8') : ''\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input }) + '\\n')\n${body}`)

const last = (): { args: string[]; input: string } => JSON.parse(read(calls).trim().split('\n').at(-1)!)

beforeEach(() => {
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`)
  return () => vi.unstubAllEnvs()
})

describe('merging', () => {
  const answer = (repository: object = {}, pullRequest: object = {}): object => ({
    data: { repository: {
      autoMergeAllowed: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerDefaultMergeMethod: 'MERGE', mergeQueue: null, ...repository,
      pullRequest: { id: 'PR_1', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED', isInMergeQueue: false, autoMergeRequest: null, ...pullRequest }
    } }
  })
  const can = (options: actions.MergeOptions): [boolean, boolean] => [MergeOptions.canMerge(options), MergeOptions.canAutoMerge(options)]

  it('offers what the repository allows, its default first', () => {
    const options = actions.parseMergeOptions(answer())
    expect(options.methods).toEqual(['merge', 'squash'])
    expect(can(options)).toEqual([true, true])
    expect(can(actions.parseMergeOptions(answer({}, { isDraft: true })))).toEqual([false, false])
    expect(can(actions.parseMergeOptions(answer({}, { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' })))).toEqual([false, false])
    expect(can(actions.parseMergeOptions(answer({}, { state: 'MERGED' })))).toEqual([false, false])
    expect(can(actions.parseMergeOptions(answer({ autoMergeAllowed: false })))).toEqual([true, false])
    expect(can(actions.parseMergeOptions(answer({}, { mergeStateStatus: 'CLEAN' })))).toEqual([true, false])
    expect(can(actions.parseMergeOptions(answer({ mergeQueue: { id: 'Q' } }, { mergeStateStatus: 'CLEAN' })))).toEqual([true, true])
    expect(actions.parseMergeOptions(answer({ mergeQueue: { id: 'Q' } }, { autoMergeRequest: { mergeMethod: 'SQUASH' } }))).toMatchObject({ merge_queue: true, auto_merge: true })
  })

  it('asks with the base as text, and says what the host does not know', async () => {
    standIn(`console.log(${JSON.stringify(JSON.stringify(answer()))})`)
    await actions.mergeOptions(cwd, 7, '@secret')
    const { args } = last()
    expect(args.slice(args.indexOf('base=@secret') - 1, args.indexOf('base=@secret') + 1)).toEqual(['-f', 'base=@secret'])
    expect(args.slice(args.indexOf('number=7') - 1, args.indexOf('number=7') + 1)).toEqual(['-F', 'number=7'])
    standIn(`console.log(JSON.stringify({ errors: [{ message: "Field 'mergeQueue' doesn't exist" }] }))`)
    await expect(actions.mergeOptions(cwd, 7, 'main')).rejects.toThrow("Field 'mergeQueue' doesn't exist")
  })

  it('merges, now or later, one or a stack', async () => {
    standIn("console.log(JSON.stringify({ status: 'pending' }))")
    await actions.merge(cwd, 7, 'squash')
    expect(last().args).toEqual(['pr', 'merge', '7', '--squash'])
    await actions.enableAutoMerge(cwd, 7, 'rebase')
    expect(last().args).toEqual(['pr', 'merge', '7', '--auto', '--rebase'])
    await actions.disableAutoMerge(cwd, 7)
    expect(last().args).toEqual(['pr', 'merge', '7', '--disable-auto'])
    await actions.leaveQueue(cwd, 'PR_7')
    expect(last().args.slice(0, 2)).toEqual(['api', 'graphql'])
    expect(await actions.mergeStack(cwd, 7, 'squash', false)).toBe('pending')
    expect(last().args.slice(-4)).toEqual(['-f', 'merge_action=direct_merge', '-f', 'merge_method=squash'])
    await actions.mergeStack(cwd, 7, 'squash', true)
    expect(last().args.slice(-2)).toEqual(['-f', 'merge_action=merge_queue'])
  })
})

describe('the files of a pull request', () => {
  it('come from every page, each with its part of the patch', () => {
    const page = (...nodes: object[]): object => ({ data: { repository: { pullRequest: { id: 'PR_9', files: { nodes } } } } })
    const [id, files] = parsePrFiles([
      page({ path: 'a.rs', additions: 3, deletions: 1, changeType: 'MODIFIED', viewerViewedState: 'VIEWED' }),
      page({ path: 'b.rs', additions: 0, deletions: 4, changeType: 'DELETED', viewerViewedState: 'UNVIEWED' })
    ])
    expect([id, files.map((f) => [f.path, f.viewed, f.deletions])]).toEqual(['PR_9', [['a.rs', true, 1], ['b.rs', false, 4]]])
    const patch = 'diff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/lib/a.rs b/lib/a.rs\ndeleted file mode 100644\n--- a/lib/a.rs\n+++ /dev/null\n@@ -1 +0,0 @@\n-z\n'
    expect(actions.filePatch(patch, 'a.rs')).toMatch(/\+y\n$/)
    expect(actions.filePatch(patch, 'a.rs')).not.toContain('lib')
    expect(actions.filePatch(patch, 'lib/a.rs')).toMatch(/-z\n$/)
    expect(actions.filePatch(patch, 'c.rs')).toBe('')
  })

  it('are marked viewed', async () => {
    standIn("console.log('{}')")
    await actions.setViewed(cwd, 'PR_9', '@odd "name".rs', true)
    const { query, variables } = JSON.parse(last().input)
    expect([query.includes('markFileAsViewed(') && !query.includes('unmark'), variables]).toEqual([true, { id: 'PR_9', path: '@odd "name".rs' }])
    await actions.setViewed(cwd, 'PR_9', 'a', false)
    expect(last().input).toContain('unmarkFileAsViewed')
  })
})

it('sends comments of any text and length', async () => {
  standIn("console.log('{}')")
  const body = `@file "quotes"\n${'x'.repeat(300_000)}`
  for (const send of [actions.commentPr, actions.commentIssue]) {
    await send(cwd, 7, body)
    expect(last().input).toBe(body)
  }
  await actions.replyToThread(cwd, 'T1', body)
  expect(JSON.parse(last().input).variables).toEqual({ id: 'T1', body })
  await actions.editIssue(cwd, 7, ' New title ', body)
  expect(last()).toMatchObject({ args: expect.arrayContaining(['New title']), input: body })
  await expect(actions.editIssue(cwd, 7, ' ', body)).rejects.toThrow()
  await actions.reopenPr(cwd, 7)
  expect(last().args).toEqual(['pr', 'reopen', '7'])
  await actions.react(cwd, 5, 'rocket')
  expect(last().args.at(-1)).toBe('content=rocket')
  await expect(actions.react(cwd, 5, 'shrug')).rejects.toThrow('unknown reaction shrug')
})

it('lists the activity, oldest first', () => {
  const items = parseTimeline([
    { event: 'labeled', actor: { login: 'a' }, created_at: '2026-01-02T00:00:00Z', label: { name: 'bug' } },
    { event: 'commented', id: 77, user: { login: 'b' }, created_at: '2026-01-01T00:00:00Z', body: 'First' },
    { event: 'subscribed', actor: { login: 'a' }, created_at: '2026-01-01T00:00:00Z' },
    { event: 'cross-referenced', actor: { login: 'c' }, created_at: '2026-01-03T00:00:00Z', source: { issue: { number: 12, title: 'Fix x' } } },
    { event: 'renamed', actor: null, created_at: '2026-01-04T00:00:00Z', rename: { from: 'old', to: 'new' } },
    { event: 'committed', author: { name: 'd', date: '2026-01-05T00:00:00Z' }, message: 'Subject\n\nBody' }
  ])
  expect(items.map((i) => [i.event, i.actor, i.detail])).toEqual([['commented', 'b', 'First'], ['labeled', 'a', 'bug'], ['cross-referenced', 'c', '#12 Fix x'], ['renamed', 'ghost', 'old → new'], ['committed', 'd', 'Subject']])
  expect(items.map((i) => i.comment_id)).toEqual([77, null, null, null, null])
})

describe('stacks', () => {
  const layer = (position: number, number: number, more: object = {}): object => ({ position, pullRequest: { number, title: 't', url: 'u', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: null, ...more } })
  const answer = (stack: object | null): object => ({ data: { repository: { pullRequest: { stack } } } })

  it('are read bottom layer first', async () => {
    const stack = parseStack(answer({ number: 4, size: 3, baseRefName: 'main', entries: { nodes: [layer(2, 12, { statusCheckRollup: { state: 'FAILURE' } }), layer(0, 10), { position: 3, pullRequest: null }, layer(1, 11)] } }))!
    expect(stack.layers.map((l) => l.number)).toEqual([10, 11, 12])
    expect([Stack.through(stack, 11), Stack.through(stack, 99)]).toEqual([[10, 11], []])
    expect(stack.layers[2]?.checks).toBe('FAILURE')
    expect(parseStack(answer(null))).toBeNull()
    // A host that knows no stacks.
    standIn(`console.log(JSON.stringify({ errors: [{ message: "Field 'stack' doesn't exist on type 'PullRequest'" }] }))`)
    expect(await actions.stack(cwd, 7)).toBeNull()
  })

  it('grow on top only', async () => {
    expect(parseStacks([{ number: 4, open: true, pull_requests: [{ number: 10 }, { number: 11 }] }])).toEqual([{ number: 4, open: true, pulls: [10, 11] }])
    const existing = (...stacks: object[]): void => void standIn(`console.log(args.includes('POST') ? '{"number":4}' : ${JSON.stringify(JSON.stringify(stacks))})`)
    const stack = (open: boolean, ...pulls: number[]): object => ({ number: 4, open, pull_requests: pulls.map((number) => ({ number })) })
    existing()
    expect(await actions.registerStack(cwd, 10, 11)).toBe(4)
    expect(last().args.slice(-5)).toEqual(['repos/{owner}/{repo}/stacks', '-F', 'pull_requests[]=10', '-F', 'pull_requests[]=11'])
    existing(stack(true, 9, 10))
    await actions.registerStack(cwd, 10, 11)
    expect(last().args.slice(-3)).toEqual(['repos/{owner}/{repo}/stacks/4/add', '-F', 'pull_requests[]=11'])
    for (const stacks of [[stack(true, 10, 12)], [stack(false, 10)], [stack(true, 10), stack(true, 10)]]) {
      existing(...stacks)
      await expect(actions.registerStack(cwd, 10, 11)).rejects.toThrow()
      expect(last().args).not.toContain('POST')
    }
  })

  it('go on the open pull request of a branch, if there is exactly one', async () => {
    standIn("console.log(JSON.stringify([{ number: 4, title: 'Below', url: 'u' }]))")
    expect(await actions.openPrForHead(cwd, 'x')).toEqual([4, 'Below'])
    standIn("console.log(JSON.stringify([{ number: 4 }, { number: 5 }]))")
    expect(await actions.openPrForHead(cwd, 'x')).toBeNull()
  })
})

describe('the log of a job', () => {
  it('is that of its failed steps, else all of it, and only the end', async () => {
    expect([actions.jobId('https://github.com/o/r/actions/runs/123/job/456?pr=7'), actions.jobId('https://ci.example.com/build/1')]).toEqual([456, null])
    standIn("if (args.includes('--log')) for (let i = 1; i <= 90000; i++) console.log('line ' + i)")
    const lines = (await actions.jobLog(cwd, 456)).split('\n')
    expect([lines.length, lines.at(-1)]).toEqual([200, 'line 90000'])
    standIn("console.log(args.includes('--log-failed') ? 'the failed step' : 'everything')")
    expect(await actions.jobLog(cwd, 456)).toBe('the failed step')
    // One that is known to have passed is asked for once.
    expect(await actions.jobLog(cwd, 456, true)).toBe('everything')
  })

  it('has what the job wrote, without what GitHub puts before every line, and ends soon after the error', async () => {
    const at = '2026-12-24T04:23:07.8323647Z '
    const said = [
      `unit\tUNKNOWN STEP\t\ufeff${at}##[group]Run npm test`, `unit\tUNKNOWN STEP\t${at}[command]npm test`, `unit\tUNKNOWN STEP\t${at}##[endgroup]`, `unit\tUNKNOWN STEP\t${at}  \x1b[31mExpected 12, got 0\x1b[39m`,
      `unit\tUNKNOWN STEP\t${at}##[error]Process completed with exit code 1.`, 'unit\tUNKNOWN STEP\t', ...Array.from({ length: 300 }, (_, i) => `unit\tClean up\t${at}clean ${i}`)
    ]
    standIn(`console.log(${JSON.stringify(said.join('\n'))})`)
    expect((await actions.jobLog(cwd, 456)).split('\n')).toEqual([
      '── unit', 'Run npm test', 'npm test', '  Expected 12, got 0', 'error: Process completed with exit code 1.', '', '── unit › Clean up', 'clean 0', 'clean 1', 'clean 2', 'clean 3'
    ])
  })
})

it('reads what is left of the quota', () => {
  const limit = actions.parseRateLimit({ resources: { core: { limit: 5000, remaining: 4990, reset: 17 }, search: { limit: 30, remaining: 30, reset: 1 }, graphql: { limit: 5000, remaining: 12, reset: 2 } } })
  expect([limit.core.remaining, limit.search.limit, limit.graphql.remaining, limit.core.reset]).toEqual([4990, 30, 12, 17])
})
