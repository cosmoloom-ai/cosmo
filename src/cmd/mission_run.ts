import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { AppConfig } from '../core/config'
import { isTrusted, setTrusted } from '../core/config/workspace_trust'
import { installCli } from '../core/install_cli'
import * as missions from '../core/missions'
import { type Mission, progress, type Step } from '../core/missions'
import { MissionDriver } from '../core/missions/driver'
import { inWords } from '../core/missions/plan_file'
import type { Question, StepState } from '../core/missions/progress'
import { Orchestrator } from '../core/orchestrator'
import { AgentKind } from '../core/providers'
import * as term from '../core/term'
import { Workspace } from '../core/workspace'
import { count, type Context, type Words } from './context'
import { Exit } from './exit'
import { find, usersOnly } from './missions'

/** The user is needed and is not there. */
const NEEDS_USER = 3
/** Ended by a signal, as shells count it. */
const INTERRUPTED = 130
/** The last one: its terminal or its connection is gone. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const TICK_MS = 1000

const WORDS: Partial<Record<StepState, string>> = {
  working: 'an agent works on it', checking: 'its checks run', reviewing: 'another agent reads it', merging: 'goes into the branch', done: 'done', stuck: 'stuck', dropped: 'left out'
}

/** Where a step is, in words; null while it only waits for its turn. */
function whereIs(mission: Mission, step: Step): string | null {
  const state = progress.stateOf(mission, step)
  const failed = state === 'working' ? step.attempts.at(-1)?.results.find(({ ok }) => !ok) : undefined
  if (!failed) return WORDS[state] ?? null
  // What Cosmo looks at by itself says in words what is wrong.
  return `back to its agent: ${step.checks.includes(failed.command) ? `\`${failed.command}\` fails` : failed.output.trim().split('\n', 1)[0]}`
}

/** What is asked, and the commands that answer it from another terminal. */
function inFull({ kind, step }: Question, id: string): string {
  switch (kind) {
    case 'plan': return `The plan is ready. Read it with \`cosmo mission show ${id}\`, start it with \`cosmo mission start ${id}\`.`
    case 'choose': return `${step!.title}: is this right? \`cosmo mission accept ${id} ${step!.id}\` or \`cosmo mission revise ${id} ${step!.id} "what to change"\``
    case 'stuck': return `${step!.title} got stuck. \`cosmo mission retry ${id} ${step!.id} "what to do differently"\` or \`cosmo mission drop ${id} ${step!.id}\``
    case 'budget': return 'It has used all its tokens.'
    case 'trouble': return `It cannot go on. When that is solved: \`cosmo mission resume ${id}\``
  }
}

interface Run extends Words {
  yes: boolean
  unattended: boolean
  trust: boolean
  detach: boolean
}

/**
 * Works on a mission without the app: on another computer, or in a script. Its agents end with this command; what was going on is begun again
 * by the next one, or by the app. With `--detach` it works on by itself, whatever happens to this terminal.
 */
export async function run(c: Context, { words: [id], yes, unattended, trust, detach }: Run): Promise<void> {
  usersOnly(c, 'have a mission worked on')
  const { state } = find(c, id!)
  if (state === 'done' || state === 'stopped') throw new Error(`this mission is ${state}`)
  if (trust) setTrusted(c.root, true)
  if (!isTrusted(c.root)) throw new Error(`no agent may work in ${c.root} yet; add --trust when you trust what is in it`)
  if (detach) return onItsOwn(c, id!, [...(yes ? ['--yes'] : []), ...(unattended ? ['--unattended'] : [])])
  installCli()
  term.setBackground(false)
  const config = AppConfig.load()
  const ws = Workspace.open(c.root)
  const lock = await ws.lock()
  const watcher = ws.watch()
  const agents = await Orchestrator.open(ws, config)
  const driver = new MissionDriver(agents, config)
  const clock = setInterval(() => {
    agents.tick()
    driver.tick()
  }, TICK_MS)
  const stopping = new AbortController()
  const stop = (): void => stopping.abort()
  for (const signal of SIGNALS) process.once(signal, stop)
  let code: number
  try {
    code = await work(c, id!, { agents, driver, yes, unattended, stopped: stopping.signal })
  } finally {
    for (const signal of SIGNALS) process.off(signal, stop)
    clearInterval(clock)
    driver.close()
    await agents.shutdown()
    watcher.close()
    lock.release()
  }
  const mission = find(c, id!)
  c.answer(mission, () => {
    if (mission.state !== 'done') return
    c.say(`${mission.title} is done: ${count(mission.steps.filter((step) => progress.stateOf(mission, step) === 'done').length, 'step')} in the branch ${mission.branch}, ${count(progress.spent(mission), 'token')}.`)
  })
  if (code !== 0) throw new Exit(code)
}

/** Has another process of this command work on the mission, and answers once that one is at it. */
async function onItsOwn(c: Context, id: string, flags: string[]): Promise<void> {
  // Said here: who looks into the log for it finds it late.
  ;(await Workspace.open(c.root).lock()).release()
  const file = path.join(c.store.runsDir(), `${id}.log`)
  const log = fs.openSync(file, 'w')
  const child = spawn(process.execPath, [process.argv[1]!, 'mission', 'run', id, ...flags], { cwd: c.root, detached: true, windowsHide: true, stdio: ['ignore', log, log] })
  fs.closeSync(log)
  await new Promise((done, failed) => child.once('spawn', done).once('error', failed))
  child.unref()
  c.answer({ id, pid: child.pid, log: file }, () => c.say(`Works on it in process ${child.pid}. What happens is in ${file}; what it asks is answered with \`cosmo mission …\` as always.`))
}

interface Work {
  agents: Orchestrator
  driver: MissionDriver
  yes: boolean
  unattended: boolean
  stopped: AbortSignal
}

/** Until the mission is over, or nobody is there to say how it goes on. The exit code. */
async function work(c: Context, id: string, { agents, driver, yes, unattended, stopped }: Work): Promise<number> {
  const { promise: over, resolve, reject } = Promise.withResolvers<number>()
  const told = new Map<string, string>()
  /** Says `what` once, until something else is said about `about`. */
  const tell = (about: string, what: string): boolean => {
    if (told.get(about) === what) return false
    told.set(about, what)
    c.note(`${new Date().toTimeString().slice(0, 5)}  ${what}`)
    return true
  }
  const needsUser = (about: string, what: string): void => {
    if (tell(about, what) && unattended) resolve(NEEDS_USER)
  }

  const start = async (mission: Mission): Promise<void> => {
    const blocked = missions.problems(mission).filter(({ blocks }) => blocks)
    if (blocked.length > 0) throw new Error(`the plan cannot start: ${blocked.map(inWords).join('; ')}`)
    const agree = yes || (c.io.interactive && !unattended && /^y(es)?$/i.test((await c.io.ask(`Start ${count(mission.steps.length, 'step')}? [y/N] `)).trim()))
    if (agree) await driver.approve(id)
    else needsUser('plan', inFull({ kind: 'plan', step: null }, id))
  }

  let asked = false
  const look = (): void => {
    const mission = missions.get(driver.store, id)
    if (!mission) return resolve(1)
    for (const step of mission.steps) {
      const words = whereIs(mission, step)
      if (words) tell(step.id, `${step.title}: ${words}`)
    }
    if (mission.state === 'done') return resolve(0)
    if (mission.state === 'stopped') return resolve(1)
    for (const question of progress.questions(mission)) {
      if (question.kind !== 'plan') needsUser(`asks ${question.kind} ${question.step?.id ?? ''}`, [mission.trouble, inFull(question, id)].filter(Boolean).join('\n       '))
      else if (!asked) {
        asked = true
        start(mission).catch(reject)
      }
    }
    // A question that was answered can come again.
    const open = new Set(progress.questions(mission).map(({ kind, step }) => `asks ${kind} ${step?.id ?? ''}`))
    for (const about of told.keys()) if (about.startsWith('asks ') && !open.has(about)) told.delete(about)
  }
  const stops = [
    driver.on('change', look),
    agents.on('run', ({ id: run }) => {
      const info = agents.run(run)
      if (info?.mission?.id !== id) return
      if (info.state === 'waiting') needsUser(`run ${run}`, `${info.title}: ${AgentKind.label(info.agent)} asks something only you can answer; open the project in the app, or give it more permissions`)
      else told.delete(`run ${run}`)
    })
  ]
  stopped.addEventListener('abort', () => resolve(INTERRUPTED), { once: true })
  try {
    const mission = find(c, id)
    if (mission.state === 'plan' && mission.steps.length === 0) {
      driver.plan(id)
      c.note(`${AgentKind.label(mission.seat.agent)} reads the project and writes the plan`)
    } else if (mission.state === 'paused') driver.resume(id)
    look()
    return await over
  } finally {
    for (const off of stops) off()
  }
}
