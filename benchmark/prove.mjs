// Proves a task: without the solution the hidden tests fail, with it all tests pass, twice the same.
// node prove.mjs [task ...]   writes tasks/<set>/<id>/expected.json
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { bench, git, options, task, tasks, work, writeJson } from './lib/common.mjs'
import { copyStart, install } from './lib/copy.mjs'
import { putTests, runTests } from './lib/tests.mjs'

const passed = results => Object.keys(results).filter(name => results[name] === 'passed').sort()

function prove(t) {
  const solution = join(bench, 'solutions', `${t.id}.patch`)
  const round = (name, { hidden, solved }) => {
    const dir = join(work, 'proof', t.id, t.project)
    const start = copyStart(t, dir)
    if (solved) git(dir, ['apply', '--binary', solution])
    const installed = install(t, dir)
    putTests(t, dir, start, { hidden })
    const first = runTests(t, dir)
    const second = hidden ? runTests(t, dir) : first
    const same = JSON.stringify(passed(first.results)) === JSON.stringify(passed(second.results))
    const failed = Object.entries(first.results).filter(([, state]) => state === 'failed').map(([test]) => test)
    console.log(`  ${name}: ${passed(first.results).length} pass, ${failed.length} fail, install ${installed} s, tests ${first.seconds} s${same ? '' : ', NOT THE SAME TWICE'}`)
    if (!passed(first.results).length) console.log(first.log)
    return { ...first, second: second.results, installed, failed, same }
  }
  console.log(t.id)
  const plain = round('start, its own tests', { hidden: false, solved: false })
  const before = round('start, hidden tests', { hidden: true, solved: false })
  const after = round('solution, hidden tests', { hidden: true, solved: true })
  if (after.failed.length) console.log('  fail with the solution:\n    ' + after.failed.join('\n    '))
  if (plain.failed.length) console.log('  fail at the start already:\n    ' + plain.failed.join('\n    '))
  // `ignore`: tests of the project that need the network.
  const good = passed(after.results).filter(name => after.second[name] === 'passed' && !t.ignore?.includes(name))
  const hidden = good.filter(name => before.results[name] !== 'passed' && before.second[name] !== 'passed')
  const existing = good.filter(name => before.results[name] === 'passed' && before.second[name] === 'passed')
  const gone = passed(plain.results).filter(name => !good.includes(name))
  if (gone.length) console.log(`  pass at the start, not with the solution (not counted): ${gone.length}\n    ` + gone.slice(0, 20).join('\n    '))
  console.log(`  hidden ${hidden.length}, existing ${existing.length}`)
  writeJson(join(t.dir, 'expected.json'), {
    seconds: { install: after.installed, tests: after.seconds },
    same: before.same && after.same,
    hidden,
    existing,
  })
}

const { _: names, keep } = options()
for (const t of names.length ? names.map(task) : tasks()) {
  if (!existsSync(join(bench, 'solutions', `${t.id}.patch`))) throw new Error(`No solution for ${t.id}`)
  prove(t)
  if (!keep) rmSync(join(work, 'proof', t.id), { recursive: true, force: true })
}
