import fs from 'node:fs'
import path from 'node:path'

/**
 * A `gh` that keeps a small GitHub in `github.json` of the test's home folder: it answers what Cosmo asks and changes what Cosmo
 * changes. Every call is noted in `gh.log`, so a test can see what would have gone to GitHub.
 */
export const GH = `
const file = path.join(process.env.COSMO_HOME_DIR, 'github.json')
const hub = JSON.parse(fs.readFileSync(file, 'utf8'))
const keep = () => fs.writeFileSync(file, JSON.stringify(hub))
const print = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value))
const input = args.includes('-') ? fs.readFileSync(0, 'utf8') : ''
const variables = args.includes('--input') ? JSON.parse(input).variables : Object.fromEntries(args.flatMap((arg, i) => (['-F', '-f'].includes(args[i - 1]) ? [[arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]] : [])))
const query = args.includes('--input') ? JSON.parse(input).query : variables.query ?? ''
fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'gh.log'), JSON.stringify({ args: args.map((arg) => (arg.startsWith('query=') ? 'query=' : arg)), input: input.slice(0, 400), id: variables.id }) + '\\n')
const now = '2026-12-20T10:00:00Z'
const me = { login: 'ada' }
const [area, verb, third] = args
const flag = (name) => args[args.indexOf(name) + 1]
const fail = (text) => { console.error(text); process.exit(1) }
const of = (list, number) => list.find((one) => one.number === Number(number)) ?? fail('not found')

if (area === 'auth') print('github.com\\n  Logged in to github.com account ada')
else if (hub.signedOut) fail('To get started with GitHub CLI, please run:  gh auth login')
else if (area === 'pr') {
  if (verb === 'list') print(args.includes('--head') ? hub.pulls.filter((pull) => pull.state === 'OPEN' && pull.headRefName === flag('--head')) : hub.pulls.filter((pull) => pull.state === flag('--state').toUpperCase()))
  else if (verb === 'view') print(/^\\d+$/.test(third) ? of(hub.pulls, third) : hub.pulls.find((pull) => pull.headRefName === third) ?? fail('no pull requests found for branch'))
  else if (verb === 'diff') print(of(hub.pulls, third).diff)
  else if (verb === 'create') {
    const made = { ...hub.blank, number: hub.pulls.length + hub.issues.length + 20, title: flag('--title'), body: input, headRefName: flag('--head'), baseRefName: flag('--base'), isDraft: args.includes('--draft') }
    made.url = 'https://github.com/acme/shop/pull/' + made.number
    hub.pulls.push(made); keep(); print(made.url)
  }
  else {
    const pull = of(hub.pulls, third)
    if (verb === 'comment') { pull.comments.push({ author: me, body: input, createdAt: now }); pull.timeline.push({ event: 'commented', id: 900 + pull.timeline.length, actor: me, body: input, created_at: now }) }
    if (verb === 'review') { pull.reviews.push({ author: me, body: input, state: args.includes('--approve') ? 'APPROVED' : 'CHANGES_REQUESTED', submittedAt: now }); pull.reviewDecision = args.includes('--approve') ? 'APPROVED' : 'CHANGES_REQUESTED' }
    if (verb === 'merge') Object.assign(pull, args.includes('--disable-auto') ? { auto: false } : hub.queue ? { queued: true } : args.includes('--auto') ? { auto: true } : { state: 'MERGED' })
    if (verb === 'close') pull.state = 'CLOSED'
    if (verb === 'reopen') pull.state = 'OPEN'
    if (verb === 'ready') pull.isDraft = false
    keep()
  }
} else if (area === 'issue') {
  if (verb === 'list') print(hub.issues.filter((issue) => issue.state === flag('--state').toUpperCase()))
  else if (verb === 'view') print(of(hub.issues, third))
  else {
    const issue = of(hub.issues, third)
    if (verb === 'comment') { issue.comments.push({ author: me, body: input, createdAt: now }); issue.timeline.push({ event: 'commented', id: 950 + issue.timeline.length, actor: me, body: input, created_at: now }) }
    if (verb === 'close') issue.state = 'CLOSED'
    if (verb === 'reopen') issue.state = 'OPEN'
    if (verb === 'edit') Object.assign(issue, { title: flag('--title'), body: input })
    keep()
  }
} else if (area === 'run') {
  if (verb === 'list') print(hub.runs)
  else if (verb === 'view' && args.includes('--job')) print(args.includes('--log-failed') ? hub.log : 'build\\tall well')
  else if (verb === 'view' && args.includes('--log-failed')) print(hub.log)
  else if (verb === 'view') print(hub.runs.find((run) => run.databaseId === Number(third)) ?? fail('not found'))
  else {
    const run = hub.runs.find((one) => one.databaseId === Number(third))
    Object.assign(run, verb === 'cancel' ? { status: 'completed', conclusion: 'cancelled' } : { status: 'in_progress', conclusion: '' })
    keep()
  }
} else if (area === 'api' && verb === 'graphql') {
  const pull = variables.number && hub.pulls.find((one) => one.number === Number(variables.number))
  const answer = (value) => print({ data: { repository: { pullRequest: value } } })
  const board = hub.boards && hub.boards.find(({ id }) => id === variables.id)
  if (query.includes('viewer { projectsV2')) { print({ data: { viewer: { projectsV2: { nodes: hub.boards ?? [] } }, repository: { projectsV2: { nodes: [] } } } }); process.exit() }
  if (query.includes('ProjectV2ItemFieldValue')) {
    if (hub.fixed) fail('GraphQL: The board is read-only')
    for (const one of hub.boards) for (const item of one.items.nodes) if (item.id === variables.item) item.fieldValueByName = query.includes('clear') ? null : { optionId: variables.option }
    keep(); print({ data: {} }); process.exit()
  }
  if (board) { print({ data: { node: board } }); process.exit() }
  if (query.includes('ResolveReviewThread') || query.includes('resolveReviewThread')) {
    for (const one of hub.pulls) for (const thread of one.threads) if (thread.id === variables.id) thread.isResolved = !query.includes('unresolve')
    keep(); print({ data: {} })
  } else if (query.includes('addPullRequestReviewThreadReply')) {
    for (const one of hub.pulls) for (const thread of one.threads) if (Object.values(variables).includes(thread.id)) thread.comments.nodes.push({ databaseId: 77, author: me, body: variables.body, url: '', createdAt: now })
    keep(); print({ data: {} })
  } else if (query.includes('arkFileAsViewed')) {
    for (const one of hub.pulls) for (const each of one.files) if (each.path === variables.path) each.viewerViewedState = query.includes('unmark') ? 'UNVIEWED' : 'VIEWED'
    keep(); print({ data: {} })
  } else if (query.includes('dequeuePullRequest')) {
    of(hub.pulls, variables.id.slice(3)).queued = false
    keep(); print({ data: {} })
  } else if (query.includes('viewerViewedState')) answer({ id: 'PR_' + pull.number, files: { nodes: pull.files, pageInfo: { hasNextPage: false } } })
  else if (query.includes('reviewThreads')) answer({ reviews: { nodes: [] }, reviewThreads: { nodes: pull.threads, pageInfo: { hasNextPage: false } } })
  else if (query.includes('autoMergeAllowed')) print({ data: { repository: { autoMergeAllowed: true, squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false, viewerDefaultMergeMethod: 'SQUASH', mergeQueue: hub.queue ? { id: 'Q1' } : null, pullRequest: { id: 'PR_' + pull.number, state: pull.state, isDraft: pull.isDraft, mergeable: pull.mergeable, mergeStateStatus: pull.standing ?? 'CLEAN', isInMergeQueue: !!pull.queued, autoMergeRequest: pull.auto ? { mergeMethod: 'SQUASH' } : null } } } })
  else if (query.includes('stack{')) answer({ stack: pull.stack ? { number: 1, size: pull.stack.length, baseRefName: 'main', entries: { nodes: pull.stack.map((number, i) => ({ position: i + 1, pullRequest: { ...of(hub.pulls, number), statusCheckRollup: { state: 'SUCCESS' } } })) } } : null })
  else print({ data: {} })
} else if (area === 'api') {
  const target = args.find((arg) => arg.startsWith('repos/')) ?? ''
  const number = Number(/issues\\/(\\d+)\\/timeline/.exec(target)?.[1])
  if (verb === 'rate_limit') { print({ resources: hub.budget ?? {} }); process.exit() }
  const top = Number(/pulls\\/(\\d+)\\/merge-async/.exec(target)?.[1])
  if (top) {
    const { stack } = of(hub.pulls, top)
    for (const one of stack.slice(0, stack.indexOf(top) + 1)) Object.assign(of(hub.pulls, one), variables.merge_action === 'merge_queue' ? { queued: true } : { state: 'MERGED' })
    keep(); print({ status: 'pending' })
  } else if (target.includes('/stacks')) {
    const numbers = args.filter((arg) => arg.startsWith('pull_requests[]=')).map((arg) => Number(arg.slice(16)))
    if (args.includes('POST')) { for (const one of numbers) of(hub.pulls, one).stack = numbers; keep(); print({ number: 1 }) } else print([])
  } else if (number) for (const event of [...hub.pulls, ...hub.issues].find((one) => one.number === number).timeline) print(event)
  else print({})
} else fail('unknown command ' + args.join(' '))`

type Row = Record<string, unknown>
const author = (login: string): Row => ({ login })

const DIFF = `diff --git a/src/cart.ts b/src/cart.ts
index 1111111..2222222 100644
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -1,3 +1,4 @@
 export const cart = []
-export const total = () => 0
+export const total = () => cart.reduce((sum, { price }) => sum + price, 0)
+export const empty = () => cart.length === 0
 export const add = (item) => cart.push(item)
diff --git a/src/gift.ts b/src/gift.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/gift.ts
@@ -0,0 +1,2 @@
+/** A card that pays for a cart. */
+export const gift = (value) => ({ price: -value })
diff --git a/docs/old.md b/docs/notes.md
similarity index 100%
rename from docs/old.md
rename to docs/notes.md
`

const pull = (number: number, title: string, branch: string, more: Row = {}): Row => ({
  number, title, body: 'Adds what a cart needs.\n\n- the total\n- [what was asked](https://example.com/asked)', state: 'OPEN', url: `https://github.com/acme/shop/pull/${number}`, headRefName: branch, baseRefName: 'main',
  isDraft: false, reviewDecision: '', author: author('grace'), updatedAt: '2026-12-20T09:00:00Z', createdAt: '2026-12-18T09:00:00Z', mergeable: 'MERGEABLE', additions: 4, deletions: 1, changedFiles: 3,
  statusCheckRollup: [], reviews: [], comments: [], timeline: [], threads: [], files: [], diff: DIFF, ...more
})
const check = (name: string, conclusion: string, job: number): Row => ({ name, workflowName: 'CI', status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: `https://github.com/acme/shop/actions/runs/5/job/${job}` })

const card = (id: string, type: string, status: string, content: Row): Row => ({
  id, type, fieldValueByName: { optionId: status }, content: { state: 'OPEN', url: `https://github.com/acme/shop/${type === 'ISSUE' ? 'issues' : 'pull'}/${String(content.number)}`, repository: { nameWithOwner: 'acme/shop' }, ...content }
})

/** A small shop's GitHub: two pull requests that stand on each other, a draft, issues and runs. */
export const HUB: Record<string, unknown> = {
  /** What a new pull request starts as. */
  blank: pull(0, '', ''),
  pulls: [
    pull(12, 'Count what is in the cart', 'cart-total', {
      reviewDecision: 'REVIEW_REQUIRED', stack: [12, 13],
      statusCheckRollup: [check('test', 'FAILURE', 501), check('build', 'SUCCESS', 502), check('lint', 'SUCCESS', 503)],
      files: [
        { path: 'docs/notes.md', additions: 0, deletions: 0, changeType: 'RENAMED', viewerViewedState: 'UNVIEWED' },
        { path: 'src/cart.ts', additions: 2, deletions: 1, changeType: 'MODIFIED', viewerViewedState: 'UNVIEWED' },
        { path: 'src/gift.ts', additions: 2, deletions: 0, changeType: 'ADDED', viewerViewedState: 'VIEWED' }
      ],
      reviews: [{ author: author('linus'), body: 'Close. The **total** needs a test.', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-19T10:00:00Z' }],
      timeline: [
        { event: 'committed', author: { name: 'Grace', date: '2026-12-18T09:00:00Z' }, message: 'Count the cart\n\nbody' },
        { event: 'labeled', actor: author('grace'), label: { name: 'cart' }, created_at: '2026-12-18T09:05:00Z' },
        { event: 'commented', id: 801, user: author('ada'), body: 'Does this also count `gift` cards?', created_at: '2026-12-18T12:00:00Z' }
      ],
      threads: [
        { id: 'T1', isResolved: false, isOutdated: false, path: 'src/cart.ts', line: 2, startLine: null, diffSide: 'RIGHT', comments: { nodes: [{ databaseId: 1, author: author('linus'), body: 'What if the price is missing?', url: '', createdAt: '2026-12-19T10:01:00Z' }] } },
        { id: 'T2', isResolved: true, isOutdated: true, path: 'src/gift.ts', line: 1, startLine: null, diffSide: 'RIGHT', comments: { nodes: [{ databaseId: 2, author: author('linus'), body: 'Typo.', url: '', createdAt: '2026-12-19T10:02:00Z' }] } }
      ]
    }),
    pull(13, 'Pay with a gift card', 'gift-card', { baseRefName: 'cart-total', stack: [12, 13] }),
    pull(14, 'Try a darker shop window that nobody has asked for yet, only to see what it looks like', 'darker', { isDraft: true, author: author('ada') }),
    pull(9, 'Open the shop', 'open-shop', { state: 'MERGED' })
  ],
  issues: [
    { number: 42, title: 'Cart is empty after signing in', body: 'Steps: add a book, **sign in**.', state: 'OPEN', url: 'https://github.com/acme/shop/issues/42', labels: [{ name: 'bug' }, { name: 'cart' }], author: author('grace'), updatedAt: '2026-12-19T10:00:00Z', createdAt: '2026-12-15T10:00:00Z', comments: [], timeline: [{ event: 'commented', id: 811, user: author('linus'), body: 'I see it, too.', created_at: '2026-12-16T10:00:00Z' }] },
    { number: 43, title: 'Sell records', body: '', state: 'OPEN', url: 'https://github.com/acme/shop/issues/43', labels: [], author: author('ada'), updatedAt: '2026-12-10T10:00:00Z', createdAt: '2026-12-10T10:00:00Z', comments: [], timeline: [] }
  ],
  runs: [
    { databaseId: 5, displayTitle: 'Count what is in the cart', workflowName: 'CI', headBranch: 'cart-total', event: 'pull_request', status: 'completed', conclusion: 'failure', url: 'https://github.com/acme/shop/actions/runs/5', createdAt: '2026-12-20T08:00:00Z', jobs: [
      { databaseId: 501, name: 'test', status: 'completed', conclusion: 'failure', startedAt: '2026-12-20T08:00:00Z', completedAt: '2026-12-20T08:03:05Z', steps: [{ name: 'Set up', status: 'completed', conclusion: 'success' }, { name: 'Run the tests', status: 'completed', conclusion: 'failure' }] },
      { databaseId: 502, name: 'build', status: 'completed', conclusion: 'success', startedAt: '2026-12-20T08:00:00Z', completedAt: '2026-12-20T08:00:42Z', steps: [] }
    ] },
    { databaseId: 4, displayTitle: 'Open the shop', workflowName: 'Release', headBranch: 'main', event: 'push', status: 'completed', conclusion: 'success', url: 'https://github.com/acme/shop/actions/runs/4', createdAt: '2026-12-18T08:00:00Z', jobs: [] }
  ],
  boards: [
    {
      id: 'P1', number: 1, title: 'Winter', url: 'https://github.com/orgs/acme/projects/1', closed: false, owner: { login: 'acme' },
      field: { id: 'F1', name: 'Status', options: [{ id: 'o1', name: 'Todo', color: 'GRAY' }, { id: 'o2', name: 'Doing', color: 'BLUE' }, { id: 'o3', name: 'Done', color: 'GREEN' }] },
      items: { pageInfo: { hasNextPage: false }, nodes: [
        card('C1', 'ISSUE', 'o1', { title: 'Cart is empty after signing in', number: 42 }), card('C2', 'PULL_REQUEST', 'o2', { title: 'Count what is in the cart', number: 12 }),
        card('C3', 'ISSUE', 'o1', { title: 'Print the price tags', number: 3, repository: { nameWithOwner: 'acme/tags' }, url: 'https://github.com/acme/tags/issues/3' }), { id: 'C4', type: 'DRAFT_ISSUE', fieldValueByName: null, content: { title: 'Think about Easter' } }
      ] }
    },
    { id: 'P2', number: 2, title: 'Summer', url: 'https://github.com/orgs/acme/projects/2', closed: true, owner: { login: 'acme' }, field: null, items: { pageInfo: { hasNextPage: false }, nodes: [] } }
  ],
  log: 'test\tRun the tests\tFAIL src/cart.test.ts\ntest\tRun the tests\tExpected 12, got 0'
}

/** Puts a GitHub into a test's home folder. */
export const hub = (home: string, change: Record<string, unknown> = {}): void => fs.writeFileSync(path.join(home, 'github.json'), JSON.stringify({ ...HUB, ...change }))
export const readHub = (home: string): { pulls: Row[]; issues: Row[]; runs: Row[]; boards: { items: { nodes: Row[] } }[] } => JSON.parse(fs.readFileSync(path.join(home, 'github.json'), 'utf8'))
/** The calls that change something on GitHub. */
export const asked = (home: string): string[] =>
  fs.readFileSync(path.join(home, 'gh.log'), 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { args: string[] }).args.join(' ')).filter((line) => !/ (list|view|diff) |^api|^auth/.test(line))
