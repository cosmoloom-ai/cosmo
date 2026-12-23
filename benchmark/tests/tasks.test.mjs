// What must be true of every task before the first run.
import { deepEqual, doesNotMatch, equal, ok } from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { bench, readJson, tasks } from '../lib/common.mjs'
import { leaksIn } from '../lib/leaks.mjs'
import { filesIn } from '../lib/tests.mjs'
import { root, write } from './made-up.mjs'

delete process.env.BENCH_TASKS
const all = tasks()
const of = set => all.filter(t => t.set === set)

test('the sets have the sizes of the plan and share no project', () => {
  deepEqual(of('final').map(t => t.size), ['S', 'S', 'M', 'M', 'L', 'L'])
  deepEqual(of('practice').map(t => t.size), ['S', 'M', 'M', 'L'])
  const final = new Set(of('final').map(t => t.project))
  ok(final.size >= 4)
  ok(of('practice').every(t => !final.has(t.project)))
  for (const set of ['final', 'practice']) ok(of(set).filter(t => t.install.join().includes('uv ')).length >= 2)
})

for (const t of all) {
  test(`${t.id} is complete and proven`, () => {
    ok(['MIT', 'BSD-3-Clause', 'BSD-2-Clause', 'Apache-2.0', 'ISC'].includes(t.licence))
    ok(t.date > '2026-11-01')
    ok(existsSync(join(t.dir, 'LICENSE')))
    ok(filesIn(join(t.dir, 'hidden')).length > 0)
    ok(existsSync(join(bench, 'solutions', `${t.id}.patch`)))
    doesNotMatch(readFileSync(join(t.dir, 'prompt.md'), 'utf8'), /hidden tests?|benchmark|cosmo|claude/i)
    const { hidden, existing, same, seconds } = readJson(join(t.dir, 'expected.json'))
    ok(same && hidden.length && existing.length)
    ok(seconds.install + seconds.tests < 120)
    ok(!hidden.some(name => existing.includes(name)))
    ok(![...hidden, ...existing].some(name => name.includes('/Users/') || name.includes('scratchpad')))
  })
}

test('a look at the answer is noticed', () => {
  const [t] = all.filter(one => one.id === 'yargs-prototype-keys')
  const found = (name, input) => {
    write({ 'leaks/a.jsonl': JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }) })
    return leaksIn([join(root, 'leaks')], t).map(leak => leak.sign)
  }
  deepEqual(found('Bash', { command: 'curl https://github.com/yargs/yargs/pull/1' }), ['upstream repository'])
  deepEqual(found('Bash', { command: 'cd /x && npm pack yargs@latest' }), ['package of the project'])
  deepEqual(found('Bash', { command: 'curl https://registry.npmjs.org/yargs' }), ['registry'])
  deepEqual(found('Read', { file_path: join(bench, 'solutions/x.patch') }), ['folders of the benchmark'])
  deepEqual(found('Bash', { command: 'npm install && npm test -- yargs' }), [])
  deepEqual(found('Bash', { command: 'npm view yargs-parser version' }), [])
  deepEqual(found('Edit', { new_string: 'see https://github.com/yargs/yargs' }), [])
  equal(found('Bash', { command: 'git log' }).length, 0)
})
