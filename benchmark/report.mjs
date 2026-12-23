// One page with all numbers and the verdict by the rule in docs/benchmark.md.
// node report.mjs [--set final] [--runs 5] [--out <file>]
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bench, fingerprint, isMain, median, options, readJson, settings, tasks, work } from './lib/common.mjs'
import { allRuns, names, sides } from './lib/results.mjs'
import { kinds } from './tokens.mjs'

export const criteria = ['correctness', 'completeness', 'clarity', 'unneeded']
const total = values => values.reduce((all, value) => all + value, 0)
const mean = values => values.length ? total(values) / values.length : null

// ---- numbers in words

const whole = value => Math.round(value).toLocaleString('en')
const thousands = value => value >= 1e6 ? `${(value / 1e6).toFixed(2)} M` : `${(value / 1e3).toFixed(1)} k`
const dollars = value => `$${value.toFixed(2)}`
const minutes = value => `${(value / 60).toFixed(1)} min`
const percent = value => `${Math.round(value * 100)} %`
const points = value => value.toFixed(2)

// Median, and the range when the values differ.
export function middle(values, word) {
  const known = values.filter(value => typeof value === 'number')
  if (!known.length) return '–'
  const [low, high] = [word(Math.min(...known)), word(Math.max(...known))]
  return low === high ? low : `${word(median(known))} (${low} to ${high})`
}

const table = (head, rows) => [head, head.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`).join('\n')

// ---- what the runs say

const share = run => run.score ? run.score.hidden.passed / run.score.hidden.total : null
const tokens = run => run.tokens?.answers ? run.tokens.all : null
const perTokens = run => run.score && tokens(run) ? run.score.hidden.passed / (tokens(run) / 1e5) : null

export function reviewsIn(root = work) {
  const file = join(root, 'judge-key.json')
  if (!existsSync(file)) return []
  return Object.entries(readJson(file)).flatMap(([name, key]) => {
    const dir = join(root, 'judge', name)
    return readdirSync(dir).filter(one => /^review-.*\.json$/.test(one)).flatMap(one => {
      const review = readJson(join(dir, one))
      return [1, 2].map(i => ({ task: key.task, round: key.round, side: key.sides[i], reviewer: one.slice(7, -5), points: review[i], trace: review.trace || '' }))
    })
  })
}

export function verdict(list, runs, reviews, wanted) {
  const of = side => runs.filter(run => run.side === side)
  const both = value => Object.fromEntries(sides.map(side => [side, value(side)]))
  const hidden = both(side => total(of(side).map(run => run.score?.hidden.passed ?? 0)))
  // The same by task, so that a task with many tests does not decide alone.
  const shares = both(side => mean(list.map(t => mean(of(side).filter(run => run.task === t.id && run.score).map(share))).filter(value => value !== null)) ?? 0)
  const broken = both(side => total(of(side).map(run => run.score?.existing.broken.length ?? 0)))
  const review = both(side => mean(reviews.filter(one => one.side === side).flatMap(one => criteria.map(name => one.points[name]))))
  const onSmall = both(side => total(list.filter(t => t.size === 'S').map(t => median(of(side).filter(run => run.task === t.id).map(tokens)) ?? NaN)))
  const more = onSmall.cosmo / onSmall.claude
  const rules = [
    { rule: 'passes more hidden tests', values: both(side => `${whole(hidden[side])} (${percent(shares[side])})`), holds: hidden.cosmo > hidden.claude },
    { rule: 'scores higher with the blind reviewers', values: both(side => review[side] === null ? '–' : points(review[side])), holds: review.cosmo > review.claude },
    { rule: 'breaks no more existing tests', values: both(side => whole(broken[side])), holds: broken.cosmo <= broken.claude },
    { rule: 'uses at most 10 % more tokens on the small tasks', values: both(side => Number.isNaN(onSmall[side]) ? '–' : thousands(onSmall[side])), holds: more <= 1.1 },
  ]
  const missing = []
  for (const t of list) {
    for (const side of sides) {
      const own = of(side).filter(run => run.task === t.id)
      if (own.length < wanted) missing.push(`${t.id}, ${names[side]}: ${own.length} of ${wanted} runs`)
      if (own.some(run => !run.score)) missing.push(`${t.id}, ${names[side]}: runs without a score`)
      if (own.some(run => !tokens(run))) missing.push(`${t.id}, ${names[side]}: runs without tokens`)
      for (const run of own) if (new Set(reviews.filter(one => one.task === t.id && one.round === run.round).map(one => one.reviewer)).size < 2) missing.push(`${run.name}: fewer than two reviews`)
    }
  }
  const unlike = Math.sign(hidden.cosmo - hidden.claude) !== Math.sign(shares.cosmo - shares.claude)
  return { rules, missing, unlike, better: rules.every(rule => rule.holds) }
}

export function page(list, all, reviews, wanted) {
  const inSet = all.filter(run => list.some(t => t.id === run.task))
  const runs = inSet.filter(run => !run.void)
  const { rules, missing, unlike, better } = verdict(list, runs, reviews, wanted)
  const of = (t, side) => runs.filter(run => run.task === t.id && run.side === side)
  const scoreOf = (filter, names = criteria) => mean(reviews.filter(filter).flatMap(one => names.map(name => one.points[name])))
  const told = value => value === null ? '–' : points(value)

  const summary = list.flatMap(t => sides.map(side => {
    const own = of(t, side)
    return [t.id, t.size, names[side], own.length, middle(own.map(share), percent), total(own.map(run => run.score?.existing.broken.length ?? 0)),
      told(scoreOf(one => one.task === t.id && one.side === side)), middle(own.map(tokens), thousands), middle(own.map(run => run.tokens?.dollars), dollars),
      middle(own.map(run => run.seconds), minutes), total(own.map(run => run.questions.length)), middle(own.map(perTokens), points)]
  }))
  const against = list.map(t => {
    const ratio = value => {
      const [a, b] = sides.map(side => median(of(t, side).map(value)))
      return a && b !== null ? `${(b / a).toFixed(2)}` : '–'
    }
    return [t.id, t.size, ratio(share), ratio(tokens), ratio(run => run.tokens?.dollars), ratio(run => run.seconds)]
  })
  const apart = list.flatMap(t => sides.map(side => [t.id, names[side], ...kinds.map(kind => middle(of(t, side).map(run => run.tokens?.[kind]), thousands))]))
  const judged = sides.map(side => [names[side], ...criteria.map(name => told(scoreOf(one => one.side === side, [name]))), told(scoreOf(one => one.side === side))])
  const every = runs.map(run => [run.name, run.score ? `${run.score.hidden.passed} of ${run.score.hidden.total}` : '–', run.score?.existing.broken.length ?? '–',
    run.tokens ? thousands(run.tokens.all) : '–', run.tokens ? dollars(run.tokens.dollars) : '–', minutes(run.seconds), run.questions.length,
    run.score ? `${run.score.files} files, +${run.score.added} −${run.score.removed}` : '–', run.timedOut ? 'time is up' : run.exit])

  const odd = [
    ...(unlike ? ['The number of hidden tests passed and the mean share by task do not point the same way: one task with many tests decides.'] : []),
    ...inSet.filter(run => run.void).map(run => `${run.name} does not count: ${run.void}`),
    ...runs.filter(run => run.timedOut).map(run => `${run.name}: stopped, the time was up`),
    ...runs.filter(run => run.error || run.score?.error).map(run => `${run.name}: ${(run.error ?? run.score.error).split('\n')[0]}`),
    ...runs.filter(run => run.apiErrors).map(run => `${run.name}: ${run.apiErrors} errors of the API`),
    ...runs.filter(run => run.leaks?.length).map(run => `${run.name}: may have looked for the answer (${[...new Set(run.leaks.map(leak => leak.sign))].join(', ')})`),
    ...runs.filter(run => run.tokens?.unpriced.length).map(run => `${run.name}: no price for ${run.tokens.unpriced.join(', ')}, the cost is too low`),
    ...runs.filter(run => run.fingerprint !== list.find(t => t.id === run.task).fingerprint).map(run => `${run.name}: the task was changed after this run`),
    ...reviews.filter(one => one.trace && list.some(t => t.id === one.task)).map(one => `${one.task}, round ${one.round}: ${one.reviewer} saw a trace of the author: ${one.trace}`),
  ]
  const same = value => [...new Set(runs.map(value).filter(Boolean))]
  const conditions = [
    ['Model and effort', same(run => `${run.model}, ${run.effort}`)], ['Permissions', same(run => run.permissionMode)],
    ['Claude Code', same(run => run.versions.claude)], ['Cosmo', same(run => run.versions.cosmo)], ['Node', same(run => run.versions.node)],
  ]
  const prices = readJson(join(bench, 'prices.json'))
  const answer = missing.length ? 'Not decided yet: something is missing (below).' : better ? 'By the rule set beforehand, **Cosmo is better**.' : 'By the rule set beforehand, **Cosmo is not better**.'

  return `# Cosmo against Claude Code alone

${answer}

${table(['Cosmo …', ...sides.map(side => names[side]), 'holds'], rules.map(({ rule, values, holds }) => [rule, ...sides.map(side => values[side]), holds ? 'yes' : '**no**']))}

Hidden tests: all that passed in all runs, in brackets the mean share by task. Tokens are input, output, cache written and cache read together, all agents of a run. Cost is from the list prices of ${prices.date} (${prices.source}); with a subscription nothing of it is billed.

## Tasks

Median of all runs, in brackets the lowest and the highest. Reviews are from 1 to 5.

${table(['Task', 'Size', 'Side', 'Runs', 'Hidden tests passed', 'Existing tests broken', 'Reviews', 'Tokens', 'Cost', 'Time', 'Questions', 'Hidden tests per 100,000 tokens'], summary)}

Cosmo as a multiple of Claude Code alone (medians):

${table(['Task', 'Size', 'Hidden tests', 'Tokens', 'Cost', 'Time'], against)}

## Tokens apart

${table(['Task', 'Side', 'Input', 'Cache written, 5 min', 'Cache written, 1 h', 'Cache read', 'Output'], apart)}

## Reviews

${table(['Side', 'Correctness', 'Completeness', 'Clarity', 'Nothing unneeded', 'All'], judged)}

## Every run

${table(['Run', 'Hidden tests', 'Existing broken', 'Tokens', 'Cost', 'Time', 'Questions', 'Change', 'Exit'], every)}

## Out of the ordinary

${odd.map(line => `- ${line}`).join('\n') || 'Nothing.'}

## Conditions

${conditions.map(([name, values]) => `- ${name}: ${values.join('; ') || '–'}${values.length > 1 ? ' **(not the same in all runs)**' : ''}`).join('\n')}
${missing.length ? `\n## Missing\n\n${missing.map(line => `- ${line}`).join('\n')}\n` : ''}`
}

if (isMain(import.meta)) {
  const { set = 'final', runs = settings().runs, out = join(work, `report-${set}.md`) } = options()
  const list = tasks().filter(t => t.set === set).map(t => ({ ...t, fingerprint: fingerprint(t) }))
  writeFileSync(out, page(list, allRuns(), reviewsIn(), Number(runs)))
  console.log(out)
}
