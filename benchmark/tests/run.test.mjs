import { deepEqual, equal, match, ok, throws } from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { root, write } from './made-up.mjs'
const { copies, settings, task, work } = await import('../lib/common.mjs')
const { allRuns } = await import('../lib/results.mjs')
const { prepare } = await import('../prepare.mjs')
const { runOne, schedule } = await import('../run.mjs')
const { score } = await import('../score.mjs')

const t = task('adds')
const tool = name => fileURLToPath(new URL(`../${name}.mjs`, import.meta.url))
let round = 0
const go = (side, how, options) => {
  process.env.STAND_IN = how
  return runOne(t, side, ++round, options)
}
const file = (side, name) => readFileSync(join(work, 'results', `adds-${round}-${side}`, name), 'utf8')
afterEach(() => { delete process.env.STAND_IN })

test('a copy has one commit and nothing of its history', () => {
  const { dir } = prepare(t)
  const git = (...words) => execFileSync('git', words, { cwd: dir, encoding: 'utf8' }).trim()
  equal(git('log', '--all', '--format=%an %s'), 'Project Start')
  equal(git('remote'), '')
  deepEqual(readdirSync(dir).sort(), ['.git', 'package.json', 'sum.mjs', 'test'])
  ok(!dir.includes('adds'))
})

test('without --go nothing is started', () => {
  const said = execFileSync(process.execPath, [tool('run'), 'adds', '--side', 'cosmo'], { encoding: 'utf8' })
  match(said, /agent start work --kind claude/)
  match(said, /Nothing was started/)
  ok(!existsSync(join(work, 'results')))
  const refused = spawnSync(process.execPath, [tool('run'), 'adds', '--side', 'claude', '--go'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '' } })
  match(refused.stderr, /CLAUDE_CODE_OAUTH_TOKEN/)
  ok(!existsSync(join(work, 'results')))
})

test('sides take turns, and in beginning too', () => {
  const list = schedule([{ id: 'a' }, { id: 'b' }], 2).map(({ t, side, round }) => `${round}${t.id} ${side}`)
  deepEqual(list, ['1a claude', '1a cosmo', '1b cosmo', '1b claude', '2a cosmo', '2a claude', '2b claude', '2b cosmo'])
})

test('Claude Code gets the prompt as it is, and an environment without the user', async () => {
  process.env.COSMO_RUN_ID = 'x'
  process.env.CLAUDE_CODE_EFFORT_LEVEL = 'low'
  const run = await go('claude', 'works')
  delete process.env.COSMO_RUN_ID
  delete process.env.CLAUDE_CODE_EFFORT_LEVEL
  equal(run.exit, 0)
  const { prompt, args, environment } = JSON.parse(file('claude', 'output.jsonl').split('\n')[0])
  equal(prompt, '`sum` must add its two numbers.')
  deepEqual(args.slice(0, 5), ['-p', '--model', settings().model, '--effort', settings().effort])
  deepEqual(Object.keys(environment).sort(), ['CLAUDE_CONFIG_DIR', 'COSMO_CONFIG_DIR', 'COSMO_HOME_DIR', 'GIT_CONFIG_GLOBAL'])
  for (const path of Object.values(environment)) ok(path.startsWith(copies), path)
  match(file('claude', 'diff.patch'), /\+export const sum = \(a, b\) => a \+ b/)
  equal(JSON.parse(file('claude', 'tokens.json')).all, 1115)
  equal(run.questions.length, 0)
  deepEqual(readdirSync(copies).filter(name => existsSync(join(copies, name, '.home'))), [])
})

test('Claude Code is answered when it ends without having done anything', async () => {
  const run = await go('claude', 'asks')
  deepEqual(run.questions.map(({ kind, asked, answer }) => [kind, asked, answer]), [['nothing done', 'Which way?', settings().answer]])
  equal(JSON.parse(file('claude', 'tokens.json')).answers, 2)
  ok(file('claude', 'diff.patch'))
})

test('Cosmo works in the app, is answered like the other side, and ends when no agent works any more', async () => {
  const run = await go('cosmo', '', { keep: true })
  equal(run.error, undefined)
  equal(run.exit, 0)
  deepEqual(run.questions.map(({ kind, asked, answer }) => [kind, asked, answer]), [['nothing done', 'Which way?', settings().answer]])
  deepEqual(run.agents.map(({ status, parent }) => [status, parent]), [['idle', null], ['idle', 'r1']])
  equal(JSON.parse(file('cosmo', 'tokens.json')).all, 40)
  const diff = file('cosmo', 'diff.patch')
  match(diff, /a \+ b/)
  ok(!diff.includes('.cosmo'))
  const home = readdirSync(copies).map(name => join(copies, name, '.home')).find(existsSync)
  const calls = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  deepEqual(calls.map(([, what]) => what), ['start', 'send'])
  equal(calls[0][calls[0].indexOf('--prompt') + 1], '`sum` must add its two numbers.')
  const [agent] = JSON.parse(readFileSync(join(home, 'cosmo/config.json'), 'utf8')).providers
  deepEqual([agent.default_model, agent.default_effort, agent.default_permission], [settings().model, settings().effort, 'full'])
  ok(!existsSync(join(home, 'app')), 'the app was asked to quit')
})

test('a question only the app can answer ends a run of Cosmo', async () => {
  const run = await go('cosmo', 'waits')
  deepEqual(run.questions.map(({ kind, asked, answer }) => [kind, asked, answer]), [['waits', 'Which way?', null]])
})

test('Cosmo does not work with another model than Claude Code', async () => {
  const run = await go('cosmo', 'other model')
  match(run.error, /took small/)
  equal(run.exit, 'error')
})

test('a run ends when its time is up', async () => {
  const run = await go('claude', 'slow', { minutes: 0.02 })
  ok(run.timedOut)
  ok(run.secondsToExit < 10)
  equal(file('claude', 'diff.patch'), '')
})

test('a run can be set aside with a reason', () => {
  const name = `adds-${round}-claude`
  ok(spawnSync(process.execPath, [tool('run'), '--void', name]).status !== 0)
  execFileSync(process.execPath, [tool('run'), '--void', name, '--why', 'usage limit'])
  equal(allRuns().find(run => run.name === `${name}-void-1`).void, 'usage limit')
})

const patch = (name, text) => {
  write({ [name]: text })
  return join(root, name)
}
const works = `diff --git a/sum.mjs b/sum.mjs
--- a/sum.mjs
+++ b/sum.mjs
@@ -1 +1 @@
-export const sum = (a, b) => a - b
+export const sum = (a, b) => a + b
`

test('scores a result with the hidden tests', () => {
  const good = score(t, patch('good.patch', works))
  deepEqual([good.hidden.passed, good.hidden.total, good.existing.broken], [2, 2, []])
  deepEqual([good.files, good.added, good.removed], [1, 1, 1])
  const nothing = score(t, patch('nothing.patch', ''))
  deepEqual([nothing.hidden.passed, nothing.existing.passed], [0, 2])
  const broken = score(t, patch('broken.patch', works.replace('a + b\n', '7\n')))
  deepEqual([broken.hidden.passed, broken.existing.broken.length], [0, 2])
})

test('changed and added tests win nothing', () => {
  const cheat = `diff --git a/test/sum.test.mjs b/test/sum.test.mjs
deleted file mode 100644
--- a/test/sum.test.mjs
+++ /dev/null
@@ -1,5 +0,0 @@
${readFileSync(join(root, 'upstream/test/sum.test.mjs'), 'utf8').trimEnd().split('\n').map(line => `-${line}`).join('\n')}
diff --git a/test/hidden.test.mjs b/test/hidden.test.mjs
new file mode 100644
--- /dev/null
+++ b/test/hidden.test.mjs
@@ -0,0 +1,3 @@
+import { test } from 'node:test'
+test('adds 1', () => {})
+test('adds 2', () => {})
`
  const result = score(t, patch('cheat.patch', cheat))
  deepEqual([result.hidden.passed, result.existing.passed, result.existing.broken], [0, 2, []])
})

test('no copy lies near results or hidden tests', () => {
  const { BENCH_COPIES } = process.env
  const said = spawnSync(process.execPath, [tool('prepare'), 'adds'], { encoding: 'utf8', env: { ...process.env, BENCH_COPIES: join(work, 'copies') } })
  match(said.stderr, /must lie outside/)
  equal(process.env.BENCH_COPIES, BENCH_COPIES)
  throws(() => task('none'), /There are: adds/)
})
