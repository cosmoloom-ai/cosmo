import { ReportState, Refused } from '../../../core/agent_report'
import { AppConfig } from '../../../core/config'
import { Team } from '../../../core/teams'
import { MethodError } from '../../../core/control'
import { catalogueLabel } from '../../../core/detect'
import { RunSpec } from '../../../core/orchestrator'
import { agentByName } from '../../../core/orchestrator/agent_name'
import { encodeKeys, keysParam, lastLines, parseKeys, ReadSource, status, untilStates, validAgentName, type Status } from '../../../core/pane_api'
import { invalid } from '../../../core/pane_api/errors'
import { paneSession } from '../../../core/panes'
import { strs } from '../../../core/util/fields'
import type { Desk, Methods, Params } from '../method'
import type { Agent } from '../rooms'
import { until } from '../waits'
import { readText } from './panes'

const NAME_RULE = 'a name is [a-z][a-z0-9_-]{0,31}'
const START_MS = { least: 3_001, usual: 30_000, most: 300_000 }
/** After a prompt an agent starts to work within this, or something is wrong. */
const STALLED_MS = 5_000
/** An agent that said nothing to a prompt and rests this long is done with it. */
const RESTS_MS = 2_000

const isTimeout = (e: unknown): boolean => e instanceof MethodError && e.code === 'timeout'

/** `cosmo agent …`: the sessions. */
export function agentMethods({ app, book, rooms, records }: Desk): Methods {
  const { sessions } = app
  /** The app's older calls say `id`. */
  const about = (params: Params): Agent => rooms.agent(params.text('agent') ?? params.need('id'))
  const again = ({ root, run }: Agent) => {
    const now = sessions.run(root, run.id)
    if (!now) throw new MethodError('agent_not_running', 'the session is gone')
    return { root, run: now }
  }
  const follow = ({ root, run }: Agent) => (changed: () => void) => sessions.on('run', (at) => {
    if (at.root === root && at.id === run.id) changed()
  })
  const free = (name: string, of: string | null): string => {
    if (!validAgentName(name)) throw invalid(NAME_RULE)
    if ([...book.names].some(([run, given]) => given === name && run !== of)) throw new MethodError('name_taken', `another agent is called ${name}`)
    return name
  }
  const statusOf = (agent: Agent): Status => status(again(agent).run.state, again(agent).run.unseen)
  const reaches = (states: Status[], ms: number | null, gone: AbortSignal, agent: Agent) => until(() => {
    return states.includes(statusOf(agent)) ? records.agent(again(agent)) : null
  }, follow(agent), { ms, gone, late: 'the agent did not reach that status in time' })

  return {
    'agent.list'(params, { workspace }) {
      const named = params.text('workspace')
      const roots = named === null && workspace === null ? rooms.roots : [rooms.workspace(named, workspace)]
      return { agents: roots.flatMap((root) => rooms.agents(root).map((agent) => records.agent(agent))) }
    },
    'agent.get': (params) => records.agent(about(params)),
    'agent.show'(params) {
      const { handle: _, workspace: __, kind, kind_label, ...run } = records.agent(about(params))
      return { ...run, agent: kind, agent_name: kind_label }
    },
    async 'agent.read'(params) {
      const { root, run } = about(params)
      const source = ReadSource.parse(params.get('source'))
      const [lines, ansi, session] = [params.count('lines', 'limit'), params.text('format') === 'ansi', sessions.of(root).terminal(run.id)]
      const said = async (): Promise<string> => (run.connected ? sessions.of(root).conversation(run.id) : (await sessions.of(root).log(run.id)).join('\n'))
      const read = session ? readText(session, source, lines, ansi) : { ...lastLines(await said(), lines), revision: 0 }
      return { terminal: records.agentHandle({ root, run }), source, format: session && ansi ? 'ansi' : 'text', ...read, lines: read.text.split(/\r?\n/) }
    },
    'agent.send'(params) {
      const { root, run } = about(params)
      sessions.of(root).sendToSession(run.id, params.need('text'))
      return {}
    },
    'agent.focus'(params) {
      const { root, run } = about(params)
      rooms.show(root, { place: 'task', run: run.id })
      return {}
    },
    'agent.stop'(params) {
      const { root, run } = about(params)
      sessions.of(root).stop(run.id)
      return {}
    },
    'agent.input'(params) {
      const { root, run } = about(params)
      const keys = parseKeys(keysParam(params.get('keys')))
      const session = sessions.of(root).terminal(run.id)
      if (!session && run.connected) throw new MethodError('agent_has_no_terminal', 'Cosmo is connected to this agent directly: use `agent send` for messages; questions are answered in Cosmo')
      if (!session) throw new MethodError('agent_not_running', 'the agent is not running')
      session.input(session.with((vt) => encodeKeys(vt, keys)))
      return {}
    },
    'agent.rename'(params) {
      const agent = about(params)
      const name = params.text('name')
      if (name === null) book.names.delete(agent.run.id)
      else book.names.set(agent.run.id, free(name, agent.run.id))
      return records.agent(agent)
    },

    async 'agent.prompt'(params, _request, gone) {
      const agent = about(params)
      const text = params.need('text')
      if (agent.run.state === 'waiting') throw new MethodError('agent_blocked', agent.run.connected ? 'the agent waits for the user to answer in Cosmo' : 'the agent waits for an answer: read it, then answer with `agent send-keys`')
      const wait = params.get('wait') as { until?: unknown; timeout_ms?: unknown } | null | undefined
      const states = wait ? untilStates(wait.until) : null
      sessions.of(agent.root).sendToSession(agent.run.id, text)
      if (!states) return records.agent(again(agent))

      const limit = typeof wait!.timeout_ms === 'number' ? wait!.timeout_ms : null
      const from = performance.now()
      const left = (): number | null => (limit === null ? null : Math.max(0, limit - (performance.now() - from)))
      const chat = () => sessions.of(agent.root).chat(agent.run.id)
      const changes = (changed: () => void): (() => void) => {
        const stops = [follow(agent)(changed), sessions.on('chat', ({ id }) => id === agent.run.id && changed())]
        return () => stops.forEach((stop) => stop())
      }
      const isAtWork = (): true | null => (['working', 'blocked'].includes(statusOf(agent)) ? true : null)
      const isAnswered = (): boolean => chat()?.entries.at(-1)?.item.type !== 'user_message'
      // One that works, or starts, takes it when it is done with what it does: how that ends is not the answer.
      const isTaken = (): true | null => (chat()?.queued.length || chat()?.entries.some(({ delivery }) => delivery === 'typed') ? null : true)
      await until(isTaken, changes, { ms: left(), gone, late: 'the agent did not get to the prompt in time' })
      await until(isAtWork, follow(agent), { ms: Math.min(STALLED_MS, left() ?? STALLED_MS), gone, late: '' }).catch((e: unknown) => {
        if (!isTimeout(e) || gone.aborted) throw e
        throw new MethodError('agent_prompt_stalled', 'no work started within five seconds of the prompt: read the agent before trying again')
      })
      for (;;) {
        const found = await reaches(states, left(), gone, agent)
        if (isAtWork() || isAnswered()) return found
        // Between two turns it rests for a moment too, with the prompt still the last word.
        const goesOn = await until(() => isAtWork() ?? (isAnswered() || null), changes, { ms: RESTS_MS, gone, late: '' }).catch((e: unknown) => {
          if (!isTimeout(e) || gone.aborted) throw e
          return false
        })
        if (!goesOn) return found
      }
    },
    'agent.wait': (params, _request, gone) => reaches(untilStates(params.get('until')), params.number('timeout_ms'), gone, about(params)),

    'agent.start'(params, { workspace }, gone) {
      const name = free(params.need('name'), null)
      const word = params.need('kind')
      const kind = agentByName(word)
      if (!kind) throw invalid(`unknown agent kind \`${word}\``)
      const ms = params.number('timeout_ms') ?? START_MS.usual
      if (ms < START_MS.least || ms > START_MS.most) throw invalid(`\`timeout_ms\` is more than 3000 and at most ${START_MS.most}`)
      // A terminal says where: the agent runs in its folder, in a terminal of its own.
      const beside = params.text('terminal')
      const at = beside === null ? null : rooms.pane(beside, null, null)
      const root = at?.root || rooms.workspace(params.text('workspace'), workspace)
      const { command, default_model: model, default_effort: effort, default_permission: permission } = AppConfig.provider(app.settings.get(), kind)
      const args = strs(params.get('args'))
      const team = params.text('team')
      const id = sessions.of(root).startWithArgs({
        ...RunSpec.default(), title: name, prompt: params.text('prompt') ?? '', seat: { agent: kind, model, effort, permission },
        cwd: params.text('cwd') ?? (at && app.terminals.folder(at)), placement: 'main', team: team === null ? null : Team.named(app.settings.get().teams, team)
      }, args)
      book.names.set(id, name)
      const agent = rooms.agent(id)
      return until(() => {
        const now = again(agent)
        const { state, starting, screen_prompt, last_line } = now.run
        if (!records.agent(now).live) throw new MethodError('agent_not_running', `the agent exited while starting: ${last_line}`)
        const isUp = !starting && state !== 'queued'
        if (state === 'waiting' && now.run.connected) throw new MethodError('agent_not_ready', 'the agent waits for the user to answer in Cosmo')
        if (state === 'waiting' || (isUp && screen_prompt)) throw new MethodError('agent_not_ready', 'the agent shows a prompt or dialog: read it and answer with `agent send-keys`')
        return isUp ? { agent: records.agent(now), argv: [command, ...args] } : null
      }, follow(agent), { ms, gone, late: 'the agent was not ready in time' })
    },

    'agent.report': (params) => report(params, false),
    'agent.release': (params) => report(params, true),
    'agent.explain'(params) {
      const named = params.need('agent')
      const key = rooms.terminal(named)
      const run = paneSession(key.id)
      const session = app.terminals.session(key)
      const info = run === null ? null : rooms.agent(run).run
      const label = info ? (catalogueLabel(info.agent) ?? info.agent) : app.terminals.of(key.root).agents.get(key.id)?.label
      if (label === undefined) throw new MethodError('no_agent_here', `no agent was found running in ${named}`)
      if (info?.connected) return { agent: label, state: info.state, connected: true, session_status: status(info.state, info.unseen) }
      if (!session) throw new MethodError('failed', 'the terminal is not running')
      // What the session makes of it with Cosmo's other signals: hooks, questions, helpers.
      return { ...session.explain(label), ...(info && { session_status: status(info.state, info.unseen) }) }
    }
  }

  /** An agent's hook or plugin about the agent itself. */
  function report(params: Params, release: boolean): { applied: boolean } {
    const key = rooms.terminal(params.text('terminal') ?? params.need('caller'))
    const run = paneSession(key.id)
    const [source, agent, seq] = [params.need('source'), params.need('agent'), params.number('seq')]
    const session = app.terminals.session(key)
    if (!session) throw new MethodError('failed', 'the terminal is not running')
    const found = run === null ? app.terminals.of(key.root).agents.get(key.id) : null
    const running = run !== null ? catalogueLabel(rooms.agent(run).run.agent) : found?.process ? found.label : null
    if (release) return { applied: session.withReports((reports) => reports.release(source, agent, seq)) }
    const [word, own] = [params.text('state'), params.text('session')]
    if (word === null && own === null) throw invalid('give `state`, `session` or both')
    const state = word === null ? null : ReportState.parse(word)
    if (word !== null && state === null) throw invalid('`state` is idle, working, blocked or unknown')
    try {
      return { applied: session.withReports((reports) => (state === null ? reports.reportSession(source, agent, own!, seq) : reports.report(source, agent, state, params.text('message'), own, seq, running))) }
    } catch (e) {
      throw e instanceof Refused ? new MethodError(e.kind, e.message) : e
    }
  }
}

