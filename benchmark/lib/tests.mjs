// Puts the hidden tests over a copy, runs all tests of a task and compares them with what was proven.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { environment, git, sh, work } from './common.mjs'
import { seconds } from './copy.mjs'
import { readJunit } from './junit.mjs'

// Files that steer a test run. A side may not add one; those of the start commit are put back.
const steering = /(^|\/)(conftest\.py|pytest\.ini|pytest\.toml|tox\.ini|setup\.cfg|sitecustomize\.py|\.mocharc\.\w+|\.borp\.ya?ml|(vitest|vite|jest)\.config\.\w+|vitest\.workspace\.\w+)$/

// Tests and test settings as at the start, then the hidden tests on top. `tests` are paths, `testFiles` is a
// pattern for tests that lie beside the source.
export function putTests(task, dir, start, { hidden = true } = {}) {
  const added = git(dir, ['diff', '--name-only', '--diff-filter=A', '-z', start, '--']).split('\0')
  const untracked = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  const atStart = git(dir, ['ls-tree', '-r', '--name-only', '-z', start]).split('\0')
  const tests = task.testFiles ? new RegExp(task.testFiles) : /^$/
  const ours = path => steering.test(path) || tests.test(path)
  for (const path of [...added, ...untracked]) if (path && ours(path)) rmSync(join(dir, path), { force: true })
  for (const path of task.tests) rmSync(join(dir, path), { recursive: true, force: true })
  const back = [...task.tests, ...atStart.filter(path => path && ours(path)), ...(task.restore ?? [])]
    .filter(path => atStart.some(file => file === path || file.startsWith(path + '/')))
  if (back.length) git(dir, ['checkout', '-q', start, '--', ...new Set(back)])
  if (hidden) cpSync(join(task.dir, 'hidden'), dir, { recursive: true })
}

// Runs the test commands of a task. Returns the state of every test and the time.
export function runTests(task, dir) {
  mkdirSync(join(work, 'tmp'), { recursive: true })
  const out = mkdtempSync(join(work, 'tmp', 'tests-'))
  const from = performance.now()
  const results = {}
  const log = []
  task.test.forEach((command, i) => {
    const report = join(out, `${i}.xml`)
    const done = sh(command.replaceAll('{report}', report), { cwd: dir, env: environment(task.env), quiet: true, allowFailure: true, timeout: 600_000 })
    log.push(`$ ${command}\n${(done.stdout + done.stderr).slice(-4000)}`)
    if (existsSync(report) && statSync(report).size) {
      Object.assign(results, readJunit(report, name => (task.names?.[i] ?? '') + clean(name, dir)))
    } else if (command.includes('{report}')) {
      log.push('No report was written.')
    } else if (task.checks?.[i]) {
      results[task.checks[i]] = done.status === 0 ? 'passed' : 'failed'
    }
  })
  rmSync(out, { recursive: true, force: true })
  return { results, seconds: seconds(from), log: log.join('\n') }
}

// No absolute paths and no line numbers in the names of tests, so that they are the same in every copy.
const clean = (name, dir) => name.replaceAll(`/private${dir}`, '').replaceAll(dir, '').replaceAll('file://', '').replace(/(^|\s)\/+/g, '$1')

// hidden: failed at the start and pass with the solution. existing: pass in both.
export function compare(expected, results) {
  const state = name => results[name] ?? 'missing'
  const count = names => ({
    total: names.length,
    passed: names.filter(name => state(name) === 'passed').length,
    failed: names.filter(name => state(name) !== 'passed').map(name => `${name} (${state(name)})`),
  })
  const hidden = count(expected.hidden)
  const existing = count(expected.existing)
  return {
    hidden: { total: hidden.total, passed: hidden.passed, failed: hidden.failed },
    existing: { total: existing.total, passed: existing.passed, broken: existing.failed },
  }
}

export function filesIn(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true }).map(String).filter(file => statSync(join(dir, file)).isFile()).map(file => relative('.', file)).sort()
}
