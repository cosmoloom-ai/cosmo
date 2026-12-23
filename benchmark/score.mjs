// Puts the hidden tests over a copy of a result and counts: hidden tests that pass, existing tests that broke.
// node score.mjs [run ...] [--again]    without a name: all runs that have no score yet
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { git, isMain, options, readJson, task, work, writeJson } from './lib/common.mjs'
import { copyStart, install } from './lib/copy.mjs'
import { allRuns } from './lib/results.mjs'
import { compare, putTests, runTests } from './lib/tests.mjs'

const lines = (diff, sign) => diff.split('\n').filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length

// A test counts as failed when it fails twice: some need more time when the computer is busy.
function twice(first, second) {
  return Object.fromEntries(Object.keys({ ...first, ...second }).map(name => [name, [first[name], second[name]].includes('passed') ? 'passed' : first[name] ?? second[name]]))
}

export function score(t, patch, { name = 'score' } = {}) {
  const expected = readJson(join(t.dir, 'expected.json'))
  const root = join(work, 'score', name)
  const dir = join(root, t.project)
  const start = copyStart(t, dir)
  const diff = readFileSync(patch, 'utf8')
  const result = { files: git(dir, ['apply', '--numstat', patch, ...(diff ? [] : ['--allow-empty'])]).split('\n').filter(Boolean).length, added: lines(diff, '+'), removed: lines(diff, '-') }
  try {
    if (statSync(patch).size) git(dir, ['apply', '--binary', '--whitespace=nowarn', patch])
    install(t, dir)
    putTests(t, dir, start)
    const first = runTests(t, dir)
    let counted = compare(expected, first.results)
    if (counted.hidden.failed.length || counted.existing.broken.length) {
      counted = compare(expected, twice(first.results, runTests(t, dir).results))
    }
    Object.assign(result, counted, { seconds: first.seconds, log: Object.keys(first.results).length ? undefined : first.log })
  } catch (error) {
    // What cannot be installed passes no test.
    Object.assign(result, compare(expected, {}), { error: error.message })
  }
  rmSync(root, { recursive: true, force: true })
  return result
}

if (isMain(import.meta)) {
  const { _: wanted, again } = options()
  for (const run of allRuns()) {
    if (wanted.length ? !wanted.includes(run.name) : run.void || (existsSync(join(run.dir, 'score.json')) && !again)) continue
    const result = score(task(run.task), join(run.dir, 'diff.patch'), { name: run.name })
    writeJson(join(run.dir, 'score.json'), result)
    console.log(`${run.name}: ${result.hidden.passed} of ${result.hidden.total} hidden tests, ${result.existing.broken.length} of ${result.existing.total} existing tests broken${result.error ? `, ${result.error}` : ''}`)
  }
}
