import { AgentKind, type Effort, type Permission, type Protocol } from '../providers'
import { Seat } from '../seat'
import { abilitiesOf, ChatSource, type ChatEntry, type ContextUsage } from '../session'
import { bool, count, fields, oneOf, optStr, str, strs } from '../util/fields'

const STATES = ['queued', 'working', 'waiting', 'waiting_on_agent', 'idle', 'done', 'failed', 'stopped'] as const

/**
 * `waiting` needs the user: a permission request, a question, a prompt on the agent's screen. `waiting_on_agent` waits for
 * another agent, nothing for the user to do. `idle`: the turn is over, the terminal stays open for more.
 */
export type RunState = (typeof STATES)[number]

const LIVE: ReadonlySet<RunState> = new Set(['queued', 'working', 'waiting', 'waiting_on_agent', 'idle'])
const BUSY: ReadonlySet<RunState> = new Set(['working', 'waiting', 'waiting_on_agent'])

export const RunState = {
  from: (raw: unknown): RunState => oneOf(raw, STATES, 'queued'),
  isLive: (state: RunState): boolean => LIVE.has(state),
  /** In a turn; these count against the limits on agents at work. */
  isBusy: (state: RunState): boolean => BUSY.has(state),
  needsYou: (state: RunState): boolean => state === 'waiting',
  /** Its text's key in the locales. */
  key: (state: RunState): string => (state === 'waiting_on_agent' ? 'run.waiting_agent' : `run.${state}`)
}

/** Where a session works: in a git worktree of its own, or in the project's own folder. */
export type Placement = 'worktree' | 'main'

export const Placement = {
  default: (): Placement => 'worktree',
  from: (raw: unknown): Placement => oneOf(raw, ['worktree', 'main'], 'worktree')
}

/** What to run. */
export interface RunSpec {
  title: string
  /** Its first message, just as it goes to the agent; empty: the agent waits for one. */
  prompt: string
  seat: Seat
  placement: Placement
  /** With `placement: 'worktree'`: the branch its own branch starts from (null: HEAD). Then it runs there or not at all, never in the main folder. */
  base: string | null
  /** Work in this folder (that of another session) instead of deciding. */
  cwd: string | null
  /** The session whose agent handed it this work. */
  parent: string | null
  /** Sessions of the same parent whose work has to be done before this one begins. */
  after: string[]
  /** The session whose work it goes on with, in the same folder, since that one stopped on a usage limit. */
  continues: string | null
  /** Its agent may divide its work among this team (`ANYONE`: among agents like itself); null: it works alone. */
  team: string | null
  /** What it is in the team of its parent; null: nothing special. */
  role: string | null
  /** Told with its first message, and not shown as something the user said. */
  part: string
  /** It is only to look. */
  looks: boolean
  /** Tokens it may use, as they are shown with it; 0: as many as it needs. */
  max_tokens: number
}

export const RunSpec = {
  default: (): RunSpec => ({
    title: '',
    prompt: '',
    seat: Seat.default(),
    placement: Placement.default(),
    base: null,
    cwd: null,
    parent: null,
    after: [],
    continues: null,
    team: null,
    role: null,
    part: '',
    looks: false,
    max_tokens: 0
  }),

  from(raw: unknown): RunSpec {
    const f = fields(raw)
    return {
      title: str(f.title, ''),
      prompt: str(f.prompt, ''),
      seat: Seat.from(f.seat),
      placement: Placement.from(f.placement),
      base: optStr(f.base),
      cwd: optStr(f.cwd),
      parent: optStr(f.parent),
      after: strs(f.after),
      continues: optStr(f.continues),
      team: optStr(f.team),
      role: optStr(f.role),
      part: str(f.part, ''),
      looks: bool(f.looks, false),
      max_tokens: count(f.max_tokens)
    }
  }
}

/** Why a working run counts as stuck: no output for a long time, or one error over and over. */
export type Stall = 'silent' | 'repeating_error'

export const Stall = {
  key: (stall: Stall): string => (stall === 'silent' ? 'stall.silent' : 'stall.repeating')
}

export interface AgentCan {
  /** Take a message in the middle of a turn. */
  steer: boolean
  /** Go back to an earlier message. */
  rewind: boolean
  /** End its turn and stay. */
  interrupt: boolean
  /** Go on in its terminal, or connected, with the same conversation. */
  switch: boolean
}

/** What can be done with `agent`; `protocol`: Cosmo is connected to it. `here`: it runs on this computer. */
export function canOf(agent: AgentKind, protocol?: Protocol, here = true): AgentCan {
  const { steers, transcript, interrupt } = abilitiesOf(agent, protocol)
  const both = here && (AgentKind.spec(agent).connection?.same_sessions ?? false)
  return { steer: steers, rewind: transcript, interrupt: protocol !== undefined || interrupt.length > 0, switch: both }
}

/** What the UI shows about a run (a session). */
export interface RunInfo {
  id: string
  title: string
  agent: AgentKind
  model: string
  effort: Effort
  permission: Permission
  state: RunState
  /** The session whose agent handed it this work. */
  parent: string | null
  /** The team its agent divides work among, and what it is in that of its parent. */
  team: string | null
  role: string | null
  cwd: string
  branch: string | null
  /** Unix seconds. */
  started: number
  ended: number | null
  /** What the agent's screen says it is doing. */
  last_line: string
  stalled: Stall | null
  /** The agent's own session id, once known. */
  session: string | null
  /** Where the chat comes from. */
  chat_source: ChatSource
  /** Once its agent ended: a follow-up goes on with the agent's own conversation; otherwise it starts a new one in the same folder. */
  resumable: boolean
  /** Moves whenever the chat changes. */
  chat_revision: number
  /** For `waiting_on_agent`: the titles of the sessions it waits for. */
  waiting_for: string[]
  /** The agent's process runs but its UI takes no input yet; messages are held until it does. */
  starting: boolean
  /** Cosmo is connected to the agent itself; it has no terminal. */
  connected: boolean
  /** The agent waits at a prompt only its terminal shows (sign-in, a menu): the chat shows the terminal. */
  screen_prompt: boolean
  /** Finished a turn while the user was not looking. */
  unseen: boolean
  /** Stopped by Cosmo after idling out of sight; opening it brings the agent back. */
  hibernated: boolean
  /** The agent is on a usage limit: messages for it wait until the reset, another account or "Resume". */
  limited: boolean
  /** Then Cosmo continues it by itself at this time (Unix seconds). */
  limit_reset: number | null
  /** What an agent at rest left running (a server, a watcher), by the names of the programs. */
  background: string[]
  /** What can be done with this agent; a button for the rest would not work. */
  can: AgentCan
}

export const RunInfo = {
  needsYou: (info: RunInfo): boolean => RunState.needsYou(info.state),

  /** A bare session: what notices and roll-ups read of an agent Cosmo did not start. */
  bare: (id: string, state: RunState, unseen: boolean): RunInfo => ({
    ...fromSpec(id, { ...RunSpec.default(), title: id }, '', 0),
    model: '',
    state,
    unseen
  })
}

/** The info of a run that has not started. */
export function fromSpec(id: string, spec: RunSpec, cwd: string, started: number): RunInfo {
  const { seat } = spec
  return {
    id,
    title: spec.title,
    agent: seat.agent,
    model: seat.model,
    effort: seat.effort,
    permission: seat.permission,
    state: 'queued',
    parent: spec.parent,
    team: spec.team,
    role: spec.role,
    cwd,
    branch: null,
    started,
    ended: null,
    last_line: '',
    stalled: null,
    session: null,
    chat_source: ChatSource.of(seat.agent),
    resumable: false,
    chat_revision: 0,
    waiting_for: [],
    starting: false,
    connected: false,
    screen_prompt: false,
    unseen: false,
    hibernated: false,
    limited: false,
    limit_reset: null,
    background: [],
    can: canOf(seat.agent)
  }
}

/** A session's chat as the UI draws it. Its state is not here: a turn ends without the chat changing. */
export interface ChatView {
  revision: number
  entries: readonly ChatEntry[]
  source: ChatSource
  /** Messages the agent has not received yet, and their ids in the same order. */
  queued: string[]
  queued_ids: number[]
  /** A turn failed or was interrupted, or a usage limit was reached: the queue waits for Resume. */
  queue_paused: boolean
  usage: ContextUsage | null
}

/** What a session can change while its agent runs. */
export interface LiveChange {
  model: boolean
  effort: boolean
  access: boolean
}

/** When a change takes effect: typed into the agent as soon as its turn ends, or saved for its next start. */
export type Applied = 'live' | 'next_resume'
