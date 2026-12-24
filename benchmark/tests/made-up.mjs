// A project, a task and a work folder of their own for the tests. Import it before anything from ../
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = mkdtempSync(join(tmpdir(), 'made-up-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))

export function write(files, folder = root) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof text === 'string' ? text : JSON.stringify(text))
  }
}

const here = dirname(fileURLToPath(import.meta.url))
const project = join(root, 'upstream')
const git = (...words) => execFileSync('git', words, { cwd: project, encoding: 'utf8' }).trim()
const test = (name, body) => `import { test } from 'node:test'\nimport { strictEqual } from 'node:assert'\nimport { sum } from '../sum.mjs'\n${body.map((line, i) => `test('${name} ${i + 1}', () => ${line})\n`).join('')}`

write({
  'sum.mjs': 'export const sum = (a, b) => a - b\n',
  'package.json': { name: 'made-up', type: 'module' },
  'test/sum.test.mjs': test('zero', ['strictEqual(sum(0, 0), 0)', 'strictEqual(sum(1, 0), 1)']),
}, project)
git('init', '-q', '-b', 'main')
git('add', '-A')
git('-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '-m', 'Secret history')

write({
  'tasks/practice/adds/task.json': {
    order: 1, size: 'S', kind: 'x', title: 'Adds', project: 'adder', repo: project, licence: 'MIT', start: git('rev-parse', 'HEAD'), date: '2026-12-01',
    install: ['true'], tests: ['test'], test: ['node --test --test-reporter=junit --test-reporter-destination={report} test/*.test.mjs'],
  },
  'tasks/practice/adds/prompt.md': '`sum` must add its two numbers.\n',
  'tasks/practice/adds/hidden/test/hidden.test.mjs': test('adds', ['strictEqual(sum(1, 2), 3)', 'strictEqual(sum(-1, 1), 0)']),
  'tasks/practice/adds/expected.json': {
    hidden: ['test/hidden.test.mjs > adds 1', 'test/hidden.test.mjs > adds 2'], existing: ['test/sum.test.mjs > zero 1', 'test/sum.test.mjs > zero 2'],
  },
})

Object.assign(process.env, {
  BENCH_TASKS: join(root, 'tasks'), BENCH_WORK: join(root, 'work'), BENCH_COPIES: join(root, 'copies'),
  BENCH_CLAUDE: join(here, 'stand-ins', 'claude.mjs'), BENCH_COSMO: join(here, 'stand-ins', 'cosmo.mjs'), BENCH_APP: join(here, 'stand-ins', 'app.mjs'), BENCH_LOOK_MS: '50',
})
