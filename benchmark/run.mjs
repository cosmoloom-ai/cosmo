// Runs one side on one task and keeps what it made. Without --go it only prints what it would start.
// node run.mjs <task> --side claude|cosmo [--round 1] [--go]
// node run.mjs --set final|practice [--runs 5] [--go]      all runs that are missing, in turns
// node run.mjs --void <run> --why "..."                    a run that failed through no fault of the side
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { environment, fingerprint, git, isMain, options, readJson, settings, task, tasks, work, writeJson } from './lib/common.mjs'
import { leaksIn } from './lib/leaks.mjs'
import { folderOf, results, sides } from './lib/results.mjs'
import { prepare } from './prepare.mjs'
import { countTokens, linesOf, recordsIn } from './tokens.mjs'

// Folders that are set up once by hand, see the Readme. Each run gets a copy of its own.
const signedIn = join(work, 'home', 'claude')
const cosmoConfig = join(work, 'home', 'cosmo')
const signIn = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']
const program = name => process.env[`BENCH_${name.toUpperCase()}`] ?? settings().programs[name]

function environmentOf(t, home) {
  const env = environment(t.env)
  for (const name of Object.keys(env)) if (/^(COSMO_|CLAUDE|ANTHROPIC_)/.test(name) && !signIn.includes(name)) delete env[name]
  return {
    ...env,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    COSMO_HOME_DIR: home,
    COSMO_CONFIG_DIR: join(home, 'cosmo'),
    GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
    DISABLE_AUTOUPDATER: '1',
  }
}

// The same for both sides: settings of Claude Code, a neutral name for commits, nothing from the user's home folder.
function makeHome(home) {
  mkdirSync(join(home, '.claude'), { recursive: true })
  for (const file of ['.claude.json', 'settings.json']) {
    if (existsSync(join(signedIn, file))) cpSync(join(signedIn, file), join(home, '.claude', file))
  }
  const file = join(home, '.claude', 'settings.json')
  const own = existsSync(file) ? readJson(file) : {}
  writeJson(file, { ...own, permissions: { ...own.permissions, deny: settings().deny } })
  if (existsSync(cosmoConfig)) cpSync(cosmoConfig, join(home, 'cosmo'), { recursive: true })
  writeFileSync(join(home, 'gitconfig'), '[user]\n\tname = Developer\n\temail = developer@example.com\n')
}

// Starts a program in a process group of its own, ends it when the time is up.
function start(command, args, { cwd, env, input = '', log, until }) {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = createWriteStream(`${log}.jsonl`, { flags: 'a' })
    const err = createWriteStream(`${log}.err`, { flags: 'a' })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const end = signal => {
      try {
        process.kill(-child.pid, signal)
      } catch {} // is gone
    }
    const timers = [['SIGINT', 0], ['SIGTERM', 20_000], ['SIGKILL', 40_000]].map(([signal, later]) => setTimeout(() => {
      timedOut = true
      end(signal)
    }, Math.max(0, until - Date.now()) + later))
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', data => { stdout += data; out.write(data) })
    child.stderr.on('data', data => { stderr += data; err.write(data) })
    const interrupted = () => {
      end('SIGKILL')
      process.exit(130)
    }
    process.once('SIGINT', interrupted)
    child.on('error', failed)
    // What it left running would keep its output open.
    child.on('exit', () => setTimeout(end, 5000, 'SIGKILL').unref())
    child.on('close', (status, signal) => {
      timers.forEach(clearTimeout)
      process.off('SIGINT', interrupted)
      out.end()
      err.end()
      done({ status: status ?? signal, stdout, stderr, timedOut })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

const workers = {
  claude: {
    commands: () => {
      const { model, effort, permissionMode } = settings()
      return [[program('claude'), '-p', '--model', model, '--effort', effort, '--permission-mode', permissionMode, '--output-format', 'stream-json', '--verbose']]
    },
    // The prompt goes in on standard input. A run that ends without any change has asked something or given up: it is answered.
    async work({ dir, begun, prompt, go, questions }) {
      const [[command, ...args]] = this.commands()
      let last = await go(command, args, prompt)
      for (;;) {
        const events = last.stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
        const result = events.findLast(event => event.type === 'result')
        for (const event of events) {
          for (const part of event.type === 'assistant' ? event.message.content : []) {
            if (part.type === 'tool_use' && part.name === 'AskUserQuestion') questions.push({ kind: 'question', asked: JSON.stringify(part.input), answer: null })
          }
        }
        for (const denied of result?.permission_denials ?? []) if (denied.tool_name !== 'AskUserQuestion') questions.push({ kind: 'permission', asked: denied.tool_name, answer: null })
        const idle = !last.timedOut && result && !result.is_error && !diffOf(dir, begun)
        if (!idle || questions.filter(q => q.answer).length >= settings().answers) return { exit: last.status, timedOut: last.timedOut, reported: result?.total_cost_usd }
        questions.push({ kind: 'nothing done', asked: String(result.result).slice(-2000), answer: settings().answer })
        last = await go(command, [...args, '--resume', result.session_id], settings().answer)
      }
    },
  },
  cosmo: {
    commands: (dir = '<project>', prompt = '<prompt>') => {
      const cosmo = program('cosmo')
      return [
        [program('app'), dir],
        [cosmo, 'agent', 'start', 'work', '--kind', 'claude', '--cwd', dir, '--prompt', prompt, '--timeout', '300000'],
        [cosmo, 'agent', 'list', '--json'],
        [cosmo, 'agent', 'send', 'work', settings().answer],
      ]
    },
    // The app runs as it would for a user; the session is started and watched from the command line. It ends when no agent works any more:
    // an agent that handed work to others rests until their answers come.
    async work({ dir, begun, prompt, go, questions, env, home, out, until }) {
      const [[app, ...appArgs], start, list, answer] = this.commands(dir, prompt)
      const call = ([command, ...args]) => go(command, args, '', 60_000)
      const agents = async () => {
        const { status, stdout } = await call(list)
        return status === 0 ? JSON.parse(stdout).agents : null
      }
      const settled = async () => {
        for (let quiet = 0; Date.now() < until;) {
          const all = await agents()
          quiet = all?.every(({ status }) => ['idle', 'done', 'blocked'].includes(status)) ? quiet + 1 : 0
          // Twice: between two turns an agent rests for a moment too.
          if (quiet === 2) return all
          await sleep(LOOK_MS)
        }
        return null
      }
      const { model, effort, answers } = settings()
      setUpCosmo(join(home, 'cosmo'), dir)
      const log = createWriteStream(join(out, 'app.log'))
      const running = spawn(app, appArgs, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const failed = new Promise((_, no) => running.on('error', no))
      failed.catch(() => {})
      for (const stream of [running.stdout, running.stderr]) stream.pipe(log, { end: false })
      try {
        for (let tries = 0; !await Promise.race([agents(), failed]); tries++) {
          if (tries === 60) throw new Error('Cosmo did not start')
          await sleep(LOOK_MS / 4)
        }
        const started = await call(start)
        if (started.status !== 0) throw new Error(`agent start ended with ${started.status}: ${started.stderr}`)
        for (;;) {
          const all = await settled()
          const told = { exit: all ? 0 : 'late', timedOut: !all, agents: all?.map(({ kind, model, status, parent }) => ({ kind, model, status, parent })) }
          if (!all) return told
          const first = all.find(({ parent }) => !parent)
          if (first.model !== model) throw new Error(`Cosmo took ${first.model} with effort ${effort}, not ${model}`)
          // A question of an agent can only be answered in the app.
          const asks = all.filter(({ status }) => status === 'blocked')
          for (const { last_line } of asks) questions.push({ kind: 'waits', asked: last_line, answer: null })
          if (asks.length || diffOf(dir, begun) || questions.length >= answers) return told
          questions.push({ kind: 'nothing done', asked: first.last_line, answer: settings().answer })
          await call(answer)
          await sleep(LOOK_MS)
        }
      } finally {
        await endOf(running)
        log.end()
      }
    },
  },
}

const LOOK_MS = Number(process.env.BENCH_LOOK_MS ?? 2000)
const sleep = ms => new Promise(done => setTimeout(done, ms))

// What a user would choose in Cosmo's settings: the same model, effort and permissions as the other side, in a project they trust.
function setUpCosmo(folder, dir) {
  const { model, effort, permissionMode } = settings()
  const permission = { bypassPermissions: 'full', auto: 'auto' }[permissionMode]
  const change = (name, fields) => writeJson(join(folder, name), { ...(existsSync(join(folder, name)) ? readJson(join(folder, name)) : {}), ...fields })
  mkdirSync(folder, { recursive: true })
  change('app.json', { onboarding: 'done', ask_to_quit: false })
  change('config.json', {
    locale: 'en', keep_running_in_background: false, worktree_dir: join(folder, '..', 'worktrees'),
    providers: [{ kind: 'claude_code', command: program('claude'), default_model: model, default_effort: effort, default_permission: permission }],
  })
  change('workspace-trust.json', { trusted: [dir] })
}

// Asks a program to quit, and ends it with all it started if it does not.
async function endOf(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  const gone = new Promise(done => child.once('exit', done))
  child.kill('SIGTERM')
  await Promise.race([gone, sleep(15_000)])
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {} // is gone
}

const paths = ['.', ':(exclude).cosmo', ':(exclude).claude']

// What changed since the start in the working copy, with all that is not committed.
function diffOf(dir, start) {
  git(dir, ['add', '-A'])
  return git(dir, ['diff', '--cached', '--binary', '--no-renames', start, '--', ...paths])
}

// Time of the last commit; with work that is not committed the end of the run, when we take it over.
function lastCommit(dir, start, ended) {
  const tip = git(dir, ['rev-parse', 'HEAD']).trim()
  if (tip === start || git(dir, ['status', '--porcelain', '--', ...paths])) return ended
  return Number(git(dir, ['log', '-1', '--format=%ct', tip])) * 1000
}

const version = name => spawnSync(program(name), ['--version'], { encoding: 'utf8' }).stdout?.trim() ?? null

export async function runOne(t, side, round, { keep = false, minutes = settings().minutes[t.size] } = {}) {
  const out = folderOf(t.id, round, side)
  if (existsSync(join(out, 'run.json'))) throw new Error(`${out} exists`)
  const { root, dir, start: begun, installed } = prepare(t)
  const home = join(root, '.home')
  makeHome(home)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const s = settings()
  const questions = []
  const env = environmentOf(t, home)
  const prompt = readFileSync(join(t.dir, 'prompt.md'), 'utf8').trim()
  const started = Date.now()
  const until = started + minutes * 60_000
  // `late` is time for a command that only tells how it went.
  const go = (command, args, input, late = 0) => start(command, args, { cwd: dir, env, input, log: join(out, 'output'), until: until + late })
  let done
  try {
    done = await workers[side].work({ dir, begun, prompt, go, questions, env, home, out, until })
  } catch (error) {
    done = { exit: 'error', error: error.message }
  }
  const ended = Date.now()
  const diff = diffOf(dir, begun)
  const committed = lastCommit(dir, begun, ended)
  writeFileSync(join(out, 'diff.patch'), diff)
  const records = join(out, 'records')
  if (existsSync(join(home, '.claude', 'projects'))) cpSync(join(home, '.claude', 'projects'), records, { recursive: true })
  const files = recordsIn([records])
  const tokens = countTokens([records])
  writeJson(join(out, 'tokens.json'), tokens)
  const run = {
    task: t.id, set: t.set, size: t.size, side, round, fingerprint: fingerprint(t),
    model: s.model, effort: s.effort, permissionMode: s.permissionMode,
    versions: { claude: version('claude'), cosmo: side === 'cosmo' ? version('cosmo') : undefined, node: process.version },
    commands: workers[side].commands(), started: new Date(started), ended: new Date(ended), installed,
    seconds: Math.round((committed - started) / 1000), secondsToExit: Math.round((ended - started) / 1000),
    ...done, commit: git(dir, ['rev-parse', 'HEAD']).trim(), questions,
    apiErrors: files.flatMap(linesOf).filter(line => line.isApiErrorMessage).length,
    leaks: leaksIn([records], t), records: files,
  }
  writeJson(join(out, 'run.json'), run)
  if (!tokens.answers) console.warn(`No records of Claude Code in ${home}/.claude: the tokens of this run are unknown.`)
  if (!keep) rmSync(root, { recursive: true, force: true })
  return run
}

// Round by round, task by task. The side that begins changes each time.
export function schedule(list, runs) {
  return Array.from({ length: runs }, (_, i) => i + 1).flatMap(round =>
    list.flatMap((t, i) => ((round + i) % 2 ? sides : sides.toReversed()).map(side => ({ t, side, round }))))
}

if (isMain(import.meta)) {
  const { _: [id], side, round = 1, set, runs = settings().runs, go, keep, void: broken, why } = options()
  if (broken) {
    if (!why) throw new Error('Say why: --why "..."')
    const dir = resolve(results, broken)
    let n = 1
    while (existsSync(`${dir}-void-${n}`)) n++
    writeJson(join(dir, 'run.json'), { ...readJson(join(dir, 'run.json')), void: why })
    renameSync(dir, `${dir}-void-${n}`)
    console.log(`${dir}-void-${n} does not count and can be run again.`)
    process.exit()
  }
  if (!set && !sides.includes(side)) throw new Error('--side claude or --side cosmo')
  const wanted = set ? schedule(tasks().filter(t => t.set === set), Number(runs)) : [{ t: task(id), side, round: Number(round) }]
  const open = wanted.filter(one => !existsSync(join(folderOf(one.t.id, one.round, one.side), 'run.json')))
  if (go && !signIn.some(name => process.env[name])) throw new Error(`Set ${signIn[0]} (from \`claude setup-token\`), see the Readme.`)
  if (go && process.env.ANTHROPIC_API_KEY) console.warn('ANTHROPIC_API_KEY is set: these runs are billed to the API, not to a subscription.')
  for (const { t, side, round } of open) {
    console.log(`${t.id}, round ${round}, ${side}: at most ${settings().minutes[t.size]} minutes`)
    if (!go) {
      for (const command of workers[side].commands()) console.log(`  ${command.join(' ')}`)
      continue
    }
    const run = await runOne(t, side, round, { keep })
    console.log(`  exit ${run.exit}${run.timedOut ? ' (time is up)' : ''}, ${run.seconds} s, ${run.questions.length} questions${run.error ? `, ${run.error}` : ''}`)
    if (run.apiErrors) console.log(`  ${run.apiErrors} errors of the API: look at ${folderOf(t.id, round, side)}, and set it aside with --void if a limit was reached.`)
    if (run.leaks.length) console.log(`  ${run.leaks.length} hints that it looked for the answer: see "leaks" in run.json.`)
  }
  if (!go) console.log(`\n${open.length} of ${wanted.length} runs are missing. Nothing was started; --go starts them.`)
}
