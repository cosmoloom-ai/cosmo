// Paths, tasks and small helpers shared by all tools.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const bench = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Everything that is made while running lies here, never inside the project.
export const work = resolve(process.env.BENCH_WORK ?? join(homedir(), 'cosmo-bench'))

// Working copies of the sides. Apart from the rest, so that no result and no hidden test lies near them.
export const copies = resolve(process.env.BENCH_COPIES ?? join(homedir(), 'checkouts'))

export const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}

export const settings = () => readJson(join(bench, 'settings.json'))

export function tasks() {
  const root = process.env.BENCH_TASKS ?? join(bench, 'tasks')
  return ['final', 'practice'].flatMap(set => {
    const dir = join(root, set)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter(id => existsSync(join(dir, id, 'task.json')))
      .map(id => ({ ...readJson(join(dir, id, 'task.json')), id, set, dir: join(dir, id) }))
      .sort((a, b) => a.order - b.order)
  })
}

export function task(id) {
  const found = tasks().find(t => t.id === id)
  if (!found) throw new Error(`No task "${id}". There are: ${tasks().map(t => t.id).join(', ')}`)
  return found
}

// Changes when anything about a task does: tasks are fixed before the first run.
export function fingerprint(t) {
  const hash = createHash('sha256')
  for (const file of readdirSync(t.dir, { recursive: true }).map(String).sort()) {
    const path = join(t.dir, file)
    if (statSync(path).isFile()) hash.update(file).update(readFileSync(path))
  }
  return hash.digest('hex').slice(0, 12)
}

// The environment of every install, test and run: caches in the work folder, versions held at one day.
export function environment(extra = {}) {
  const cache = join(work, 'cache')
  const { packagesBefore, python } = settings()
  return {
    ...process.env,
    PATH: [join(work, 'tools', 'node_modules', '.bin'), process.env.PATH].join(':'),
    npm_config_cache: join(cache, 'npm'),
    npm_config_store_dir: join(cache, 'pnpm'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    UV_CACHE_DIR: join(cache, 'uv'),
    UV_PYTHON_INSTALL_DIR: join(cache, 'python'),
    UV_PYTHON_PREFERENCE: 'only-managed',
    UV_PYTHON: python,
    UV_EXCLUDE_NEWER: packagesBefore,
    NODE_TEST_CONTEXT: undefined, // or node --test started by a test writes no report
    ...extra,
  }
}

export function sh(command, options = {}) {
  const { cwd, env = environment(), quiet = false, allowFailure = false, timeout } = options
  const done = spawnSync('/bin/sh', ['-c', command], { cwd, env, timeout, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (done.status !== 0 && !allowFailure) {
    throw new Error(`Failed (${done.status ?? done.signal}): ${command}\n${(done.stdout + done.stderr).slice(-3000)}`)
  }
  if (!quiet && done.stderr) process.stderr.write(done.stderr)
  return done
}

export function git(cwd, args, options = {}) {
  const done = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, ...options })
  if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`)
  return done.stdout
}

// --name value, --flag and plain words.
export function options(argv = process.argv.slice(2)) {
  const found = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) found._.push(argv[i])
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) found[argv[i].slice(2)] = true
    else found[argv[i].slice(2)] = argv[++i]
  }
  return found
}

export const isMain = meta => process.argv[1] && resolve(process.argv[1]) === fileURLToPath(meta.url)

export function median(values) {
  const sorted = values.filter(v => typeof v === 'number').sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
