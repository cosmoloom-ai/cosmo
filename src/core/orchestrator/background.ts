import path from 'node:path'
import { t, tf } from '../i18n'
import * as inbox from '../inbox'
import { InboxItem } from '../inbox'
import { commandLines, processTable, type Process, type ProcessTable } from '../process_table'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Lifecycle } from './lifecycle'
import { since, type AgentProcess, type Run } from './run'
import type { Sessions } from './sessions'

/** An agent's hooks and other short programs at the end of a turn are done by then. */
const TURN_ENDS_MS = 2000
/** While something runs, it is looked at again after this. */
const LOOK_AGAIN_MS = 30_000
/** What an agent starts before its first tool are its own servers and helpers. Without a record of its tools: before this. */
const STARTED_MS = 15_000
/** An agent's record of a call is read a moment after the call began, and systems tell when a program started in whole seconds. */
const READ_LATER_MS = 2000
/** After this long with nothing but that, the user is asked. */
const ASK_AFTER_MS = 6 * 3_600_000
/** Marks the Inbox item that asks. */
const ASKS = 'background'

const SHELL = /^-?(?:sh|bash|zsh|dash|fish|ksh|login|env|cmd|powershell|pwsh|conhost)(?:\.exe)?$/i
/** What an agent runs its commands in, which stays when they are done. */
const HOLDER = /^(?:opencode-pty|codex-code-mode-host)(?:\.exe)?$/i
const INTERPRETER = /^(?:node|bun|deno|python[\d.]*|ruby|perl|php|java|tsx|ts-node)$/i

/** What agents at rest still run: a server, a watcher, a build they left in the background. That is work, so such an agent does not sleep. */
export class Background {
  private looking = false

  constructor(
    private readonly sessions: Sessions,
    private readonly lifecycle: Lifecycle
  ) {}

  /** Look at the agents whose turn ended, and again at those that still run something. */
  apply(): void {
    const due = [...this.sessions.live()].filter(({ info, proc }) => {
      if (info.state !== 'idle' || !proc.alive) return false
      const seen = proc.background_at
      if (seen === null || seen < proc.state_since) return since(proc.state_since) >= TURN_ENDS_MS
      return info.background.length > 0 && since(seen) >= LOOK_AGAIN_MS
    })
    if (due.length > 0) void this.look(due)
    for (const run of this.sessions.live()) this.ask(run)
  }

  /** The agent is to sleep: does so unless something runs by now. */
  async sleepUnlessWorking(run: Run, stillSleeps: () => boolean): Promise<void> {
    if ((await this.look([run])) && stillSleeps()) this.lifecycle.hibernate(run)
  }

  /** The user's answer to "may this stop?"; false when `id` asks something else. */
  answered(id: string, reply: string): boolean {
    const { sessions } = this
    const { store } = sessions.ws
    const item = inbox.load(store).find((one) => one.id === id)
    if (item?.ref_id !== ASKS) return false
    sessions.changeInbox(() => inbox.update(store, id, (one) => void Object.assign(one, { state: 'answered', reply })))
    const run = sessions.get(item.run_id)
    const [stop] = /^- (.*)$/m.exec(item.body)?.slice(1) ?? []
    if (run?.live && run.info.state === 'idle' && reply.trim() === stop) {
      if (sessions.resumable(run)) this.lifecycle.hibernate(run)
      else this.lifecycle.stop(run)
    }
    return true
  }

  /** False when the processes could not be read, or are being read. */
  private async look(runs: readonly Run[]): Promise<boolean> {
    if (this.looking) return false
    this.looking = true
    try {
      const procs = runs.map((run) => run.proc)
      const table = await processTable(0)
      const found = procs.map((proc) => workOf(table, proc))
      const lines = await commandLines(found.flat().map((one) => one.pid))
      runs.forEach((run, i) => {
        if (run.proc !== procs[i] || run.info.state !== 'idle') return
        run.proc.background_at = performance.now()
        const names = [...new Set(found[i]!.map((one) => programName(one.name, lines.get(one.pid) ?? '')))].sort()
        if (names.join('\n') === run.info.background.join('\n')) return
        run.info.background = names
        this.sessions.show(run)
      })
      return true
    } catch (e) {
      logWarn(`background work: ${reason(e)}`)
      return false
    } finally {
      this.looking = false
    }
  }

  private ask(run: Run): void {
    const { info, proc } = run
    if (info.state !== 'idle' || info.background.length === 0 || this.sessions.config.hibernate_after_mins === 0) return
    if (since(proc.state_since) < ASK_AFTER_MS || proc.asked_at_rest === proc.state_since) return
    proc.asked_at_rest = proc.state_since
    const body = `${tf('background.ask', { names: info.background.join(', ') })}\n- ${t('background.stop')}\n- ${t('background.leave')}`
    this.sessions.toInbox(run, { ...InboxItem.new_('question', run.label, tf('background.title', { title: info.title }), body), ref_id: ASKS })
  }
}

/** The programs an agent's tools left running, one for each thing it started: shells around them are not what it is about. */
export function workOf(table: ProcessTable, { program, first_call }: Pick<AgentProcess, 'program' | 'first_call'>): Process[] {
  const agent = table.get(program?.pid() ?? -1)
  if (!agent) return []
  const began = Math.min(agent.started + STARTED_MS, (first_call ?? Infinity) - READ_LATER_MS)
  // Agents run each command in a process group of its own, to be able to stop it; their own helpers are in theirs. Windows has no groups.
  // One without memory has ended: the agent has not asked how, and it stays listed until then.
  const isWork = (one: Process): boolean => one.started >= began && one.memory > 0 && (one.pgid === 0 || one.pgid !== agent.pgid)
  const inside = new Set<number>()
  const found: Process[] = []
  for (const pid of table.tree(agent.pid).slice(1)) {
    const one = table.get(pid)
    if (!one || inside.has(pid) || !isWork(one) || HOLDER.test(one.name)) continue
    const all = table.tree(pid)
    all.forEach((each) => inside.add(each))
    found.push(all.map((each) => table.get(each)!).find((each) => !SHELL.test(each.name)) ?? one)
  }
  return found
}

/** What people call a program: for one that runs a script, the script. */
export function programName(name: string, commandLine: string): string {
  // Some programs write a title over their command line: `npm run dev`.
  const title = /^([^\s\\/"]+)(?:\s|$)/.exec(commandLine)?.[1]
  const program = (title ?? name).replace(/\.exe$/i, '')
  if (!INTERPRETER.test(program)) return program
  const words = commandLine.split(/\s+/)
  // The path of the program may have spaces.
  const own = words.findIndex((word) => word.replace(/"$/, '').endsWith(name))
  const args = words.slice(Math.max(own, 0) + 1)
  const at = args.findIndex((arg) => !arg.startsWith('-'))
  if (at < 0 || args.slice(0, at).some((arg) => /^-(?:e|c|p|-eval|-print)$/.test(arg))) return program
  const script = args[at]!.replaceAll('\\', '/')
  const file = path.posix.basename(script)
  return /\/(?:node_modules|bin)\//.test(script) ? file.replace(/\.(?:[cm]?[jt]s|py)$/, '') : file
}
