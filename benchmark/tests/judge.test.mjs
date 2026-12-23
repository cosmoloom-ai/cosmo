import { deepEqual, equal, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { root, write } from './made-up.mjs'
const { copies, work } = await import('../lib/common.mjs')
const { anonymous, pairs } = await import('../judge.mjs')
const { reviewsIn } = await import('../report.mjs')

const part = (path, line) => `diff --git a/${path} b/${path}\nindex 123..456 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${line}\n`

test('a diff loses what tells the sides apart', () => {
  const { text, seen } = anonymous(part('a.js', `see ${copies}/12ab/x`) + part('.cosmo/notes', 'x') + part('packages/.claude/settings.json', 'x') + part('package-lock.json', 'big') + part('b.js', '// made by Claude'))
  ok(!/index 123|\.cosmo|\.claude|big/.test(text))
  ok(!text.includes(copies))
  ok(text.includes('package-lock.json (lock file') || text.includes('(lock file, left out)'))
  deepEqual(seen, ['b.js: +// made by Claude'])
  ok(text.startsWith('diff --git a/a.js') && text.includes('\n-old\n'))
})

test('only runs that both sides have make a pair', () => {
  const run = (task, round, side, more) => ({ task, round, side, ...more })
  const found = pairs([run('a', 1, 'claude'), run('a', 1, 'cosmo'), run('a', 2, 'claude'), run('b', 1, 'claude'), run('b', 1, 'cosmo', { void: 'x' })])
  equal(found.length, 1)
  equal(found[0].claude.task, 'a')
})

test('the key lies apart from what a reviewer gets', () => {
  for (const [side, line] of [['claude', 'one'], ['cosmo', 'two']]) {
    write({ [`work/results/adds-1-${side}/run.json`]: { task: 'adds', set: 'practice', side, round: 1 }, [`work/results/adds-1-${side}/diff.patch`]: part('sum.mjs', line) })
  }
  const tool = fileURLToPath(new URL('../judge.mjs', import.meta.url))
  execFileSync(process.execPath, [tool])
  execFileSync(process.execPath, [tool]) // does not make it again
  const names = readdirSync(join(work, 'judge'))
  equal(names.length, 1)
  const dir = join(work, 'judge', names[0])
  deepEqual(readdirSync(dir).sort(), ['1.diff', '2.diff', 'sheet.md', 'task.md'])
  const key = JSON.parse(readFileSync(join(work, 'judge-key.json'), 'utf8'))[names[0]]
  for (const i of [1, 2]) ok(readFileSync(join(dir, `${i}.diff`), 'utf8').includes(key.sides[i] === 'claude' ? 'one' : 'two'))
  for (const file of readdirSync(dir)) ok(!/cosmo|claude/i.test(readFileSync(join(dir, file), 'utf8')), file)

  const points = value => ({ correctness: value, completeness: value, clarity: value, unneeded: value })
  write({ [`work/judge/${names[0]}/review-a.json`]: { 1: points(key.sides[1] === 'cosmo' ? 5 : 2), 2: points(key.sides[2] === 'cosmo' ? 5 : 2), trace: '' } })
  deepEqual(reviewsIn().map(one => [one.side, one.points.clarity]).sort(), [['claude', 2], ['cosmo', 5]])
  ok(existsSync(root))
})
