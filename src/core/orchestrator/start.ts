import fs from 'node:fs'
import path from 'node:path'
import * as accounts from '../accounts'
import { Accounts, Provider } from '../accounts'
import { AppConfig } from '../config'
import { cosmoCli } from '../doctor'
import { t, tf } from '../i18n'
import { forLaunch } from '../mcp/launch'
import { now } from '../model'
import { batchArgSafe, resolve } from '../process'
import * as projectEnv from '../project_env'
import { AgentKind, type Connection, models, type Env, type Launch } from '../providers'
import * as remote from '../remote'
import type { Seat } from '../seat'
import { ChatSource, newUuid, readerWithSettings, type ReaderContext } from '../session'
import * as claude from '../session/claude'
import { logWarn, writeJson } from '../store'
import * as term from '../term'
import * as trust from '../trust'
import { sleep } from '../util/async'
import { inside, reason } from '../util/paths'
import { prepareWorktree, worktreeConfig } from '../worktree_setup'
import { type Briefing, briefingFor } from './briefing'
import { connect, connectedCommand } from './connect'
import { messageLine } from './message_line'
import { hooksFile } from './records'
import { validSessionId, type Run } from './run'
import type { Sessions } from './sessions'
import { Team } from '../teams'
import { howToWork } from './teamwork'
import { canOf } from './types'
import { carriedOver, connectionOf } from './ways'

/** How long one `cosmo wait` may take, in seconds: less than the agent lets a command run (Claude 2 minutes, Codex about 10 s). */
const waitSecs = (agent: AgentKind): number => (agent === 'claude_code' ? 100 : agent === 'codex' ? 8 : 45)
/** How long a start waits for the end of the run's process before it. */
const LAST_END_MS = 5000

/** What the agent process is started with, apart from its environment. */
export interface Plan {
  seat: Seat
  /** How Cosmo is connected to it; null: it runs in its terminal. */
  connection: Connection | null
  /** In its terminal one line. Empty: the agent starts at its prompt. */
  prompt: string
  resume: string | null
  /** The id a new Claude conversation gets. */
  fresh: string | null
  args: string[]
  /** More folders it may use. */
  folders: string[]
}

/** The message the next start begins with, just as it was written; empty: the agent waits for one. */
const firstMessage = ({ next, spec }: Pick<Run, 'next' | 'spec'>): string => (next.kind === 'fresh' ? spec.prompt : next.text).trim()

/** Whether the next start begins with a message, and so with a turn. */
export const opensTurn = (run: Run): boolean => firstMessage(run) !== ''

/**
 * Start the agent of `run` in its folder: Cosmo's arguments and variables, project secrets, MCP servers, folder trust,
 * then the terminal. `setup`: the folder is a new worktree, whose setup comes first and may take minutes. `earlier`: the answers its work builds on. When the run is stopped
 * meanwhile this goes no further. Throws what the log is told.
 */
export async function startAgent(sessions: Sessions, run: Run, setup: boolean, earlier = ''): Promise<void> {
  const { config, ws } = sessions
  const { proc, info } = run
  const { root } = ws
  const { cwd } = info
  const log = (line: string): void => sessions.log(run, line)
  const cancelled = (): void => proc.cancelled.signal.throwIfAborted()

  if (setup) await setUp(sessions, run, log)
  cancelled()

  const known = { earlier, ...(run.next.kind === 'fresh' ? await briefingFor(sessions, run) : { design: '', project: '' }) }
  cancelled()
  const plan = planFor(sessions, run, known)
  const { seat, connection } = plan
  if (seat.agent === 'ollama' && !run.extra_args.some((arg) => arg === '--model' || arg === '-m')) {
    seat.model = await models.localDefault(AppConfig.provider(config, seat.agent), seat.model).catch((e: unknown) => {
      throw new Error(`Ollama: ${reason(e)}`, { cause: e })
    })
  }
  const settings = AppConfig.provider(config, seat.agent)
  const account = await launchAccount(run, plan.resume === null)

  // The project's variables and secrets are looked up at every start: a keychain or a vault can take seconds. Cosmo's own win.
  const env: Env = (await projectEnv.resolve(root)).filter(([name]) => !name.startsWith('COSMO_'))
  env.push(
    ['COSMO_WORKSPACE', root],
    ['COSMO_RUN_ID', run.id],
    ['COSMO_PERMISSION_HOLD', String(config.permission_hold_secs)],
    ['COSMO_WAIT_SECS', String(waitSecs(seat.agent))],
    ...account.env,
    ...(info.parent === null ? [] : ([['COSMO_PARENT', info.parent]] as Env)),
    ...pathWithCosmo()
  )
  if (seat.agent === 'claude_code' && info.parent !== null && config.lean_start) env.push(...claude.shortCache([...env, ...settings.env], account.home))

  // The servers join the inline configuration the agent already gets (OpenCode's), so that comes first.
  const base: Env = [...env, ...settings.env]
  base.push(...(await AgentKind.configEnv(seat.agent, settings, seat.model, seat.effort, base)))
  const mcp = await forLaunch({
    agent: seat.agent,
    permission: seat.permission,
    acp: connection?.protocol === 'acp',
    opencodeV2: await AgentKind.opencodeV2(seat.agent, settings),
    cosmoServer: config.cosmo_mcp_server,
    // Every tool costs its description, and one that was handed work does not hand it on.
    delegates: info.parent !== null ? 'no' : Team.splits(config.teams, run.spec.team) ? 'first' : 'yes',
    knowsProject: config.project_context,
    root,
    filesDir: ws.store.runsDir(),
    runId: run.id,
    cli: cosmoCli() ?? 'cosmo',
    env: base
  })
  for (const problem of mcp.skipped) log(`⚠ MCP: ${problem}`)
  const given = new Set(mcp.env.map(([name]) => name))

  const launchWith = (line: string): Promise<Launch> =>
    AgentKind.launchWith(seat.agent, settings, seat.model, seat.effort, seat.permission, line, [...plan.args, ...run.extra_args, ...mcp.args], plan.resume)
  let launch = await launchWith(connection ? '' : plan.prompt)
  // cmd.exe reads a batch file's arguments again: a line it would change is typed once the agent is up instead. So is a command, which
  // not every agent takes in its arguments.
  if (!connection && plan.prompt && launch.typed === null && (run.isCommand(plan.prompt) || (!batchArgSafe(plan.prompt) && resolve(launch.program, env).batch))) {
    launch = { ...(await launchWith('')), typed: plan.prompt }
  }
  env.push(...mcp.env, ...launch.env.filter(([name]) => !given.has(name)))
  const command = connection ? connectedCommand(connection, launch, mcp.args, AgentKind.spec(seat.agent).only_connected) : ([launch.program, launch.args] as [string, string[]])
  run.command = command.flat()
  log(`$ ${run.command.join(' ')}`)

  // The folder trusted in the agent's own settings first, so that no trust menu takes a typed message as its answer. When that
  // does not work in time the agent asks, and the chat shows its terminal.
  const preset = config.trust_workspaces ? AgentKind.spec(seat.agent).trust : null
  if (preset !== null) await trustFolder(preset, cwd, env)
  await sleep(run.start_delay)
  run.start_delay = 0
  // Its last process writes the same conversation and has the same name in the background core.
  await Promise.race([proc.after, sleep(LAST_END_MS)])
  cancelled()

  const meta = { kind: 'agent', workspace: root, title: info.title, agent: info.agent }
  if (connection) return connect(sessions, run, { ...plan, connection, servers: mcp.servers, own_server: mcp.own }, settings, command, env, meta)
  follow(sessions, run, plan, settings, cwd, account.home)
  proc.first_text = launch.typed
  const [cols, rows] = term.startSize()
  // A workspace on a saved machine runs its agent there.
  const [program, args] = remote.agentCommand(cwd, launch.program, launch.args, launch.env) ?? [launch.program, launch.args]
  const session = await term.spawnKept(run.id, meta, program, args, cwd, env, cols, rows, null).catch((e: unknown) => {
    throw new Error(`Could not start ${launch.program}: ${reason(e)}`, { cause: e })
  })
  session.setAgent(seat.agent)
  proc.term = session
  // Stopped while the terminal started.
  if (proc.cancelled.signal.aborted) session.kill()
}

async function setUp({ ws }: Sessions, run: Run, log: (line: string) => void): Promise<void> {
  const config = worktreeConfig(ws.store)
  if (config.setup.length > 0 || config.include.length > 0) log('⚙ Preparing worktree (.cosmo/worktree.json)')
  if (!(await prepareWorktree(ws.root, run.info.cwd, config, log))) throw new Error(t('session.worktree_unprepared'))
}

/** The seat, prompt and arguments of the start `run.next` says; `run.next` is used up. `known` goes with a first message. */
function planFor(sessions: Sessions, run: Run, known: Briefing & { earlier: string }): Plan {
  const { config, ws } = sessions
  const { spec, info, extra_args } = run

  // A model or effort an automation gives in its own arguments replaces the seat's, so that no flag is given twice.
  const seat = { ...AppConfig.resolve(config, spec.seat) }
  const givenModel = extra_args[extra_args.findIndex((arg) => arg === '--model' || arg === '-m') + 1]
  const givesModel = extra_args.some((arg) => arg === '--model' || arg === '-m')
  if (givesModel) seat.model = 'default'
  if (extra_args.some((arg) => /^(--effort|--reasoning-effort|--thinking|model_reasoning_effort=.*)$/.test(arg))) seat.effort = 'default'
  if (AgentKind.isGone(seat.agent)) throw new Error(tf('link.gone', { agent: AgentKind.label(seat.agent) }))
  const connection = connectionOf(run, AppConfig.provider(config, seat.agent), seat.model)
  const next = connection ? run.next : carriedOver(sessions, run, run.next)
  run.proc.began = run.next
  run.next = { kind: 'fresh' }
  run.once_in_terminal = false
  if (next.kind === 'resume' && !validSessionId(next.session)) throw new Error(`Not resuming: ${JSON.stringify(next.session)} is not a session id`)
  info.connected = connection !== null
  info.can = canOf(seat.agent, connection?.protocol, remote.placeOf(info.cwd) === null)
  info.model = givesModel && givenModel ? givenModel : seat.model
  info.permission = seat.permission
  run.proc.model = info.model

  const resume = next.kind === 'resume' ? next.session : null
  const fresh = resume === null && seat.agent === 'claude_code' ? newUuid() : null
  const args: string[] = []
  const cosmoDir = ws.store.root()
  const folders = inside(cosmoDir, info.cwd) ? [] : [cosmoDir]
  if (seat.agent === 'claude_code') {
    // In its terminal its hooks tell Cosmo of turns and permission requests. `cosmo` is allowed in every mode and `.cosmo` is readable.
    const file = path.join(ws.store.runsDir(), `${run.id}.claude.json`)
    writeJson(file, connection ? claude.permissions([cosmoDir]) : claude.settings(cosmoCli() ?? 'cosmo', config.permission_hold_secs, [cosmoDir]))
    args.push('--settings', file, ...(fresh === null ? [] : ['--session-id', fresh]))
    if (connection && config.lean_start) args.push(...claude.withoutSpareTools(spec.looks ? 'looks' : info.parent !== null ? 'helps' : 'leads', [...AppConfig.provider(config, seat.agent).extra_args, ...extra_args]))
  } else if (seat.agent === 'codex' && folders.length > 0) {
    args.push('--add-dir', ...folders)
  }
  const words = firstMessage({ next, spec })
  const opens = words !== '' && run.proc.began.kind === 'fresh' && !run.isCommand(words)
  if (opens) run.told_how = howToWork(config, run)
  const role = opens ? spec.part + (run.told_how && `\n\n${run.told_how}`) : ''
  const asked = words && words + role + known.design + known.earlier
  // In its terminal a message of one line stays one: a file to read first costs more than it saves.
  const message = connection || asked.includes('\n') ? asked + known.project : asked
  // A terminal takes it as one line.
  return { seat, connection, prompt: connection ? message : messageLine(sessions, run, message), resume, fresh, args, folders }
}

/** Read the agent's own record of the conversation from now on. */
function follow(sessions: Sessions, run: Run, plan: Plan, settings: ReturnType<typeof AppConfig.provider>, cwd: string, home: string | null): void {
  const { info, proc } = run
  if (plan.resume === null) {
    info.session = plan.fresh
    run.source = [null, 0]
  }
  const known = run.way === 'connected' && plan.resume !== null
  if (known) skipKnown(run, home)
  run.way = 'terminal'
  const [source, offset] = run.source
  const context: ReaderContext = {
    cwd,
    started: now(),
    session: plan.resume ?? plan.fresh ?? info.session,
    source,
    offset,
    hooks: hooksFile(sessions.ws.store, run.id),
    claimed: sessions.claimed,
    home,
    known
  }
  proc.record_here = remote.placeOf(cwd) === null
  if (plan.prompt) run.expectEcho(plan.prompt, run.shown_in)
  proc.first_seq = run.shown_in
  run.shown_in = null
  proc.reader = readerWithSettings(settings, context)
  // An agent without a record of its own has no start signal: it takes input as soon as its terminal is up.
  proc.ready = ChatSource.of(plan.seat.agent) === 'terminal'
  proc.hooked = plan.args.includes('--settings')
  proc.opens_turn = plan.prompt !== ''
  info.starting = !proc.ready
  info.screen_prompt = false
}

/** What the agent said while Cosmo was connected to it is in the chat already: its record is read from here on. */
function skipKnown(run: Run, home: string | null): void {
  const file = run.source[0] ?? (run.abilities.transcript ? run.transcript(home ?? claude.configDir()) : null)
  run.source = [file, file === null ? 0 : (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0)]
}

/** The folder and variables of the account a start uses: a new conversation takes the active one, unless the user picked another. */
async function launchAccount(run: Run, newConversation: boolean): Promise<{ home: string | null; env: Env }> {
  const provider = Provider.of(run.info.agent)
  if (!provider) return { home: null, env: [] }
  const all = accounts.get()
  if (newConversation && !run.account_chosen) run.account = Accounts.active(all, provider)?.id ?? null
  const account = Accounts.get(all, run.account)
  if (account?.provider !== provider) return { home: null, env: [] }
  await accounts.prepareHome(account).catch((e: unknown) => logWarn(`account ${account.label}: ${reason(e)}`))
  const home = accounts.home(account)
  // Antigravity's records are the shared ones of the user's home; the others are read from the account's folder.
  return { home: provider === 'antigravity' ? null : home, env: accounts.envFor(provider, home) }
}

async function trustFolder(preset: Parameters<typeof trust.grant>[0], cwd: string, env: Env): Promise<void> {
  const started = performance.now()
  const outcome = await trust.grantWithin(preset, cwd, trust.TrustEnv.forLaunch(env), trust.deadline(preset))
  if (outcome === null || !['granted', 'unchanged', 'missing_config', 'not_trusted'].includes(outcome)) logWarn(trust.describe(preset, outcome, started))
}

/** PATH with the folder of the `cosmo` command first, so that agents find the one that belongs to this app. */
function pathWithCosmo(): Env {
  const cli = cosmoCli()
  return cli === null ? [] : [['PATH', [path.dirname(cli), process.env.PATH ?? ''].filter(Boolean).join(path.delimiter)]]
}
