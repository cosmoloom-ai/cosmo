import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { test } from 'node:test'
import './made-up.mjs'
const { middle, page, verdict } = await import('../report.mjs')

const list = [{ id: 'small', size: 'S', fingerprint: 'f' }, { id: 'large', size: 'L', fingerprint: 'f' }]
// Made-up runs: hidden tests passed of 10, existing tests broken, tokens.
const run = (task, side, round, passed, broken, all, more = {}) => ({
  name: `${task}-${round}-${side}`, task, side, round, fingerprint: 'f', model: 'm', effort: 'high', permissionMode: 'p', versions: { claude: '1' },
  seconds: 60 * round, questions: [], exit: 0, leaks: [],
  score: { hidden: { passed, total: 10 }, existing: { broken: Array(broken).fill('x'), total: 5 }, files: 1, added: 2, removed: 3 },
  tokens: { answers: 1, input: all, written5m: 0, written1h: 0, read: 0, output: 0, all, dollars: all / 1e5, unpriced: [] }, ...more,
})
const runs = (cosmo = {}) => [1, 2, 3].flatMap(round => list.flatMap(({ id, size }) => [
  run(id, 'claude', round, 7, 1, 100_000 * round),
  run(id, 'cosmo', round, cosmo.passed ?? 8, cosmo.broken ?? 1, (size === 'S' ? cosmo.small ?? 1.1 : 3) * 100_000 * round),
]))
const reviews = (claude = 3, cosmo = 4) => runs().flatMap(({ task, side, round }) => ['a', 'b'].map(reviewer => {
  const value = side === 'cosmo' ? cosmo : claude
  return { task, side, round, reviewer, trace: '', points: { correctness: value, completeness: value, clarity: value, unneeded: value } }
}))
const better = (...values) => verdict(list, ...values, 3).better

test('the verdict needs all four parts of the rule', () => {
  equal(better(runs(), reviews()), true)
  equal(better(runs({ passed: 7 }), reviews()), false)
  equal(better(runs(), reviews(4, 4)), false)
  equal(better(runs({ broken: 2 }), reviews()), false)
  equal(better(runs({ small: 1.2 }), reviews()), false)
  deepEqual(verdict(list, runs(), reviews(), 3).missing, [])
})

test('one task with many tests cannot decide unseen', () => {
  const many = runs().map(one => one.task === 'large' ? { ...one, score: { ...one.score, hidden: { total: 100, passed: one.side === 'cosmo' ? 80 : 75 } } } : { ...one, score: { ...one.score, hidden: { total: 10, passed: one.side === 'cosmo' ? 5 : 9 } } })
  equal(verdict(list, many, reviews(), 3).unlike, true)
  match(page(list, many, reviews(), 3), /do not point the same way/)
  equal(verdict(list, runs(), reviews(), 3).unlike, false)
})

test('there is no verdict while something is missing', () => {
  match(page(list, runs(), reviews(), 3), /\*\*Cosmo is better\*\*/)
  match(page(list, runs({ passed: 1 }), reviews(), 3), /\*\*Cosmo is not better\*\*/)
  const short = page(list, runs().slice(1), reviews(), 3)
  match(short, /Not decided yet/)
  match(short, /small, Claude Code: 2 of 3 runs/)
  match(page(list, runs(), reviews().filter(one => one.reviewer === 'a'), 3), /small-1-claude: fewer than two reviews/)
  match(page(list, [], [], 3), /Not decided yet/)
})

test('every run is on the page, also what does not count', () => {
  const all = [...runs(), run('small', 'cosmo', 4, 0, 0, 5, { void: 'usage limit' }), run('other', 'cosmo', 1, 0, 0, 5)]
  const text = page(list, all, reviews(), 3)
  for (const { name, task, void: broken } of all) equal(text.includes(broken ? `${name} does not count: usage limit` : `| ${name} |`), task !== 'other', name)
})

test('what is out of the ordinary is said', () => {
  const [first, second, ...rest] = runs()
  const text = page(list, [{ ...first, fingerprint: 'g', leaks: [{ sign: 'registry' }] }, { ...second, timedOut: true, versions: { claude: '2' } }, ...rest], reviews(), 3)
  match(text, /small-1-claude: the task was changed after this run/)
  match(text, /small-1-claude: may have looked for the answer \(registry\)/)
  match(text, /small-1-cosmo: stopped, the time was up/)
  match(text, /Claude Code: 2; 1|Claude Code: 1; 2/)
  match(text, /not the same in all runs/)
})

test('medians come with their range', () => {
  equal(middle([3, 1, 2], String), '2 (1 to 3)')
  equal(middle([1, 1], String), '1')
  equal(middle([null, undefined], String), '–')
  const text = page(list, runs(), reviews(), 3)
  match(text, /\| small \| S \| Claude Code \| 3 \| 70 % \| 3 \| 3\.00 \| 200\.0 k \(100\.0 k to 300\.0 k\) \| \$2\.00/)
  match(text, /\| large \| L \| 1\.14 \| 3\.00 \| 3\.00 \| 1\.00 \|/)
  ok(!text.includes('NaN') && !text.includes('undefined'))
})
