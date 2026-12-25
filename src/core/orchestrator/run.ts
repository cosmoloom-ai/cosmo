import fs from 'node:fs'
import type { Link } from '../link/link'
import type { Effort, Permission } from '../providers'
import { AgentKind } from '../providers'
import { abilitiesOf, type Abilities, type Chat, type Left, type LeftCommand, type SourceReader } from '../session'
import * as claude from '../session/claude'
import { rolloutOf } from '../session/codex'
import type { TermSession } from '../term'
import { now } from '../model'
import type { SlashItem } from '../session/composer_text'
import { isCommand } from './commands'
import type { SavedRun } from './records'
import { fromSpec, RunState, type RunInfo, type RunSpec } from './types'

/** How the next process of a session starts. */
export type NextStart =
  /** A new conversation, with the session's first message. */
  | { kind: 'fresh' }
  /** Go on with the agent's conversation `session`. */
  | { kind: 'resume'; session: string; text: string }
  /** The agent cannot resume: a new conversation with `text`. */
  | { kind: 'restart'; text: string }

/** An agent runs in its terminal, or Cosmo is connected to it. */
export type Way = 'terminal' | 'connected'

/** An agent's permission request waiting for Allow once / Deny. */
export interface OpenRequest {
  request: string
  tool: string
  /** What the tool is to do: two requests for one tool are told apart by it. */
  detail: string
  /** The Inbox item standing for it. */
  item: string | null
  /** A hook holds it: answered through a file. Otherwise the agent shows its own prompt: answered with keys. */
  held: boolean
  /** The answer given in Cosmo, on its way to the agent. */
  answer: boolean | null
  /** When its keys were typed. */
  typed_at: number | null
  /** Whether the agent's own prompt for it was on the screen, and since when none is. */
  shown: boolean
  gone_at: number | null
}

/** A usage limit the agent stopped on; it resets then (Unix seconds), if it said so. */
export interface Limit {
  resets_at: number | null
}

/** Whether `id` has the shape of an agent's session id. Saved records come with the workspace: nothing else becomes an argument. */
export const validSessionId = (id: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)

/** Milliseconds since `at` (`performance.now()`). */
export const since = (at: number): number => performance.now() - at

/** What Cosmo does with an agent's program, whether it is in a terminal or connected. */
export interface Program {
  /** How it ended; null while it runs. */
  tryWait(): boolean | null
  /** It went with the background core. */
  lost(): boolean
  isKept(): boolean
  pid(): number | null
  /** How long nothing came from it; null before anything did. */
  quietFor(): number | null
  kill(): void
  forget(): void
  detach(): void
  on(event: 'exit', listener: () => void): () => void
}

/** One start of a session's agent, from the queue to the end of its process. */
export class AgentProcess {
  /** Aborted when the run is stopped: a start still being prepared goes no further. */
  readonly cancelled = new AbortController()
  /** Its terminal, or Cosmo's connection to it: it has one of them. */
  term: TermSession | null = null
  link: Link | null = null
  reader: SourceReader | null = null
  /** It left the queue; its folder and command are being prepared, or it runs. */
  launched = false
  /** The agent's UI is up and takes typed input. Until then messages wait in the chat's queue. */
  ready = false
  /** Claude got Cosmo's hooks: its SessionStart says when it is ready. */
  hooked = false
  /** It starts with a message, so its first turn begins as it starts. */
  opens_turn = true
  /** Hook events arrived: permission requests come from them, not from the screen. */
  hooks_active = false
  /** The turn as the agent's own hooks or records tell it; `null` until they said anything. */
  in_turn: boolean | null = null
  /** When its last turn began. */
  turn_at: number | null = null
  /** What went on when its last turn was over, as an agent in a terminal says it. */
  left: Left = { helpers: [], commands: [] }
  /** Of the commands it left running: when they were seen to have ended, by their process. */
  readonly gone = new Map<number, number>()
  /** Its answer does not wait for them any more. */
  lets_go = false
  /** The user ended its turn, and it has not come to rest since: word of that turn's start may still come. */
  interrupted = false
  /** Inside `cosmo wait`, at most until then (`performance.now()`; Infinity: it did not say). */
  wait_until: number | null = null
  /** Open Inbox questions (item ids). */
  readonly asks = new Set<string>()
  requests: OpenRequest[] = []
  /** Since when the screen shows the agent at rest, or a prompt no request stands for. */
  shows_idle: number | null = null
  shows_prompt: number | null = null
  /** When the state last changed, or the agent became ready. */
  state_since = performance.now()
  /** The model it runs with (`info.model` may already be the next start's). */
  model = ''
  /** A first message to give it once it can take one (its command line takes none), and the chat entry that shows it. */
  first_text: string | null = null
  first_seq: number | null = null
  /** How it was to begin. */
  began: NextStart = { kind: 'fresh' }
  /** A turn began in it. */
  had_turn = false
  /** When a connected agent was told to end its turn. */
  stop_asked: number | null = null
  /** When Cosmo last typed a message, until the agent shows that it took it. */
  sent_at: number | null = null
  /** Its record is on this computer and not on the machine it runs on. */
  record_here = true
  /** When its record or a hook said something last. */
  heard_at: number | null = null
  /** When it called its first tool (Unix milliseconds). */
  first_call: number | null = null
  /** When it was last looked at what it left running, and the rest (`state_since`) the user was asked about for it. */
  background_at: number | null = null
  asked_at_rest: number | null = null
  /** The next look at its screen, and when the last one was. */
  timer: NodeJS.Timeout | undefined
  look_at = 0
  looked = 0
  /** Changes to type into the agent once it can take them. */
  readonly pending: { model?: string; effort?: Effort; access?: Permission } = {}
  /** Cosmo types such a change now: nothing else is typed meanwhile. */
  typing = false
  /** Its end is being, or was, dealt with. */
  over = false
  /** Settles when its program ended. */
  readonly ended = Promise.withResolvers<void>()
  /** What to undo when it ends: listeners and timers. */
  readonly cleanup: (() => void)[] = []

  /** `after`: when the process before it of the same run is gone. */
  constructor(readonly after: Promise<void> = Promise.resolve()) {}

  /** Something waits for the user's answer in Cosmo. */
  get asksUser(): boolean {
    return this.asks.size > 0 || this.requests.some((open) => open.answer === null)
  }

  get program(): Program | null {
    return this.link ?? this.term
  }

  /** Its program runs. */
  get alive(): boolean {
    return this.program?.tryWait() === null
  }

  /** The terminal while its program runs. */
  get running(): TermSession | null {
    return this.term?.tryWait() === null ? this.term : null
  }

  /** The same while a message typed there reaches the agent, and answers no prompt or menu instead. */
  get composer(): TermSession | null {
    const { running } = this
    return running && this.ready && this.first_text === null && !this.typing && !running.asks() ? running : null
  }

  /** Nothing it still does reaches the run. */
  detach(): void {
    clearTimeout(this.timer)
    this.reader?.stop()
    for (const undo of this.cleanup.splice(0)) undo()
  }

  /** Stop its program, or its start. */
  kill(): void {
    this.cancelled.abort()
    this.program?.kill()
  }
}

/** Lines of Cosmo's own log kept in memory; the file has them all. */
const LOG_KEPT = 2000

/** A session: its chat, its settings, and the agent process it runs now or ran last. */
export class Run {
  proc = new AgentProcess()
  next: NextStart = { kind: 'fresh' }
  /** More arguments for the agent (an automation's). */
  extra_args: string[] = []
  /** Cosmo's own lines: the command, worktree setup, errors. */
  readonly log: string[] = []
  logged_at = 0
  /** The agent's session file and how far it was read into the chat. */
  source: [path: string | null, offset: number] = [null, 0]
  /** Program and arguments of the last start; never the environment, which may hold an API key. */
  command: string[] = []
  /** The agent's UI was ready at least once. */
  ever_ready = false
  /** The session was given its name: the agent's own title never replaces it. */
  renamed = false
  /** Its parent waits for its answer. */
  owes = false
  /** What its conversation had used when Cosmo ended its turn at its limit of tokens, and from where that limit counts. */
  stopped_at: number | null = null
  counted_from = 0
  /** The checks Cosmo runs for it now, as commands. */
  checking: string[] = []
  /** The saved account it runs under (null: the system's), and whether the user picked it for this session. */
  account: string | null = null
  account_chosen = false
  /** It ran when Cosmo last quit (or its background core died): it comes back by resuming. */
  interrupted = false
  /** Stopped by the user in this process: not reopened by itself. */
  user_stopped = false
  /** Read from the workspace's own files, which may be somebody else's: its agent starts only in the workspace and its worktrees. */
  restored = false
  /** Its conversation is being cut or moved. */
  changing = false
  /** The chat entry that shows the message its next start begins with. */
  shown_in: number | null = null
  /** The user asked for this run: its worktree is made even where Cosmo runs no git by itself. */
  asked = false
  /** It is on a usage limit: nothing goes to its agent unless the user sends it at once. */
  limit: Limit | null = null
  /** Its agent ended in the middle of a turn, and not by the user's Stop. */
  cut = false
  /** When its agent was told to check what it had done before such an end (Unix seconds), the last few times. */
  told: number[] = []
  /** The names of its agent's commands, as far as known. */
  commands: ReadonlySet<string> = new Set()
  /** The commands a connected agent told of. */
  offered: readonly SlashItem[] | null = null
  /** A fork of an agent that cannot fork: its first message is to point at the earlier conversation (`carryFile`). */
  carries = false
  /** What its agent was told last about dividing work (`howToWork`). */
  told_how = ''
  /** How much of its hook log was read when the window closed and the agent went on. */
  hooks_read: number | null = null
  /** The last prompt (chat seq) a file snapshot was taken for. */
  checkpointed: number | null = null
  /** The user wants it in its terminal, or connected; null: as the agent's settings say. And only the next start in its terminal. */
  in_terminal: boolean | null = null
  once_in_terminal = false
  /** How its agent ran last. What a connected one said is in the chat already, and its own record has nothing new. */
  way: Way | null = null
  /** How long to wait before the agent starts, so that restored agents do not all start at once. */
  start_delay = 0

  private loaded: Chat | null = null

  private constructor(
    readonly info: RunInfo,
    readonly spec: RunSpec,
    private readonly readChat: () => Chat
  ) {}

  static create(id: string, spec: RunSpec, cwd: string, chat: Chat): Run {
    return new Run(fromSpec(id, spec, cwd, now()), spec, () => chat)
  }

  static restore(saved: SavedRun): Run {
    const { record } = saved
    const run = new Run(fromSpec(record.id, record.spec, record.cwd, record.started), record.spec, saved.chat)
    const session = record.session !== null && validSessionId(record.session) ? record.session : null
    const { state, branch, ended, hibernated } = record
    Object.assign(run.info, { state, branch, ended, session, hibernated })
    run.source = [record.source, record.source_offset]
    run.command = record.command
    run.ever_ready = record.ever_ready
    run.renamed = record.renamed
    run.owes = record.owes
    run.stopped_at = record.stopped_at
    run.counted_from = record.counted_from
    run.account = record.account
    run.carries = record.carries
    run.told_how = record.told_how
    run.hooks_read = record.hooks_read
    run.limit = record.limit
    run.cut = record.cut
    run.told = record.told
    run.in_terminal = record.in_terminal
    run.way = record.way
    run.offered = record.offered
    run.info.connected = record.way === 'connected'
    run.proc.launched = true
    run.restored = true
    return run
  }

  get id(): string {
    return this.info.id
  }

  /** The conversation; a saved one is read when somebody asks for it. */
  get chat(): Chat {
    if (this.loaded) return this.loaded
    this.loaded = this.readChat()
    if (this.restored) {
      // Prompts of earlier processes got their file snapshots then.
      this.checkpointed = this.loaded.entries().at(-1)?.seq ?? null
      if (!this.live) {
        // Its agent went with an earlier Cosmo: nothing it was at goes on.
        this.loaded.settleAll('expired')
        this.loaded.finishRunningTools()
        this.loaded.giveUpDelivery()
      }
    }
    this.onChat(this.loaded)
    return this.loaded
  }

  /** False: it is as it was saved, and nobody has looked at it. */
  get chatLoaded(): boolean {
    return this.loaded !== null || !this.restored
  }

  /** Called with the chat once it is there. */
  onChat: (chat: Chat) => void = () => {}

  get live(): boolean {
    return RunState.isLive(this.info.state)
  }

  /** In a turn, or it cannot be told: its folder or its start is being prepared. */
  get busy(): boolean {
    return RunState.isBusy(this.info.state) || this.info.state === 'queued'
  }

  /** What its agent has helpers of its own do, in its own program. That goes on when its turn is over. */
  get ownHelpers(): readonly string[] {
    return (this.proc.link ?? this.proc.left).helpers
  }

  /** Commands its agent says that it left running when its turn was over. */
  get leftRunning(): readonly LeftCommand[] {
    return this.proc.link?.leftRunning ?? this.proc.left.commands
  }

  /** What Cosmo can know of its agent and do with it. Of a record on another machine it sees nothing. */
  get abilities(): Abilities {
    const all = abilitiesOf(this.info.agent, this.proc.link?.protocol)
    return this.proc.record_here ? all : { ...all, confirms: false, tells_waits: false }
  }

  /** A message sent now reaches the agent, and answers no prompt or menu instead. */
  get takesMessage(): boolean {
    const { link, composer, first_text, alive } = this.proc
    if (!link) return composer !== null
    return alive && link.isOpen && first_text === null && (this.abilities.steers || !link.inTurn)
  }

  isCommand = (text: string): boolean => isCommand(text, this.commands)

  /** `typed` goes to the agent now; chat entry `seq` shows it, if one does, and says how far it came. A command leaves no trace to go by. */
  expectEcho(typed: string, seq: number | null): void {
    this.chat.expectEcho(typed, seq, this.abilities.confirms && !this.isCommand(typed))
  }

  get label(): string {
    return AgentKind.label(this.info.agent)
  }

  /**
   * Whether the agent's own conversation is there to resume. Claude writes its transcript only once it took a message, and
   * `--resume` with an id it never saved fails.
   */
  conversationExists(claudeHome: string): boolean {
    const { session, agent } = this.info
    if (session === null || AgentKind.spec(agent).resume === null) return false
    return !this.abilities.transcript || this.transcript(claudeHome) !== null
  }

  /** Claude's transcript of this session, when it is on disk. */
  transcript(claudeHome: string): string | null {
    const { session, cwd } = this.info
    const files = [this.source[0], session && claude.transcriptPathIn(claudeHome, cwd, session)]
    return files.find((file) => file && isFile(file)) ?? null
  }

  /** Add a line to Cosmo's log of this run; the oldest go when it grows long. */
  addLog(line: string): void {
    this.logged_at = performance.now()
    this.log.push(line)
    if (this.log.length > LOG_KEPT) this.log.splice(0, LOG_KEPT / 4)
  }
}

/** Claude's or Codex's own record of the conversation of `run`, in the agent's folder `home`. */
export async function recordOf(run: Run, home: string): Promise<string | null> {
  const { session, agent } = run.info
  if (abilitiesOf(agent).transcript) return run.transcript(home)
  return run.source[0] ?? (agent === 'codex' && session !== null ? rolloutOf(session, home) : null)
}

const isFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
