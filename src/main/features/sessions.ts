import type { RunInfo, RunSpec } from '../../core/orchestrator'
import { RunSpec as Spec, RunState } from '../../core/orchestrator'
import type { ChatChange } from '../../core/session'
import type { AgentKind, Effort, Permission } from '../../core/providers'
import type { ChatState, Receivers, SessionKey } from '../../shared/session'
import { coalesce } from '../../core/util/timing'
import type { HelperCost, Work } from '../../shared/work'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'
import { callingWindow } from '../ipc/server'
import { text } from '../text'

/** How often what agents used is counted anew while they work. */
const COSTS_MS = 2000

/** The agent sessions of the open workspaces: starting, talking to them, answering, ending. */
export const sessionsFeature = (app: App) => {
  const of = ({ root }: SessionKey) => app.sessions.of(root)
  const costsOf = (key: SessionKey): Promise<HelperCost[]> => {
    const orchestrator = of(key)
    const runs = orchestrator.runs()
    const below = (id: string): string[] => [id, ...runs.filter(({ parent }) => parent === id).flatMap((run) => below(run.id))]
    return Promise.all(below(key.id).flatMap((id) => runs.find((run) => run.id === id) ?? []).map(async ({ id, model, state, started, ended }) => ({
      id, model, started: state === 'queued' ? 0 : started, ended, after: orchestrator.waitsToBegin(id), spent: await orchestrator.spent(id).catch(() => null)
    })))
  }
  return {
    call: {
      /** Starts an agent; its session is there at once, its program follows. */
      start: (root: string, spec: Partial<RunSpec>): string => app.sessions.of(root).start({ ...Spec.default(), ...spec }),
      stop: (key: SessionKey): void => of(key).stop(key.id),
      restart: (key: SessionKey): void => of(key).restart(key.id),
      reopen: (key: SessionKey): boolean => of(key).reopen(key.id),
      /** Takes a session off the list, with its chat. */
      remove: (key: SessionKey): string[] => of(key).remove(key.id),
      rename: (key: SessionKey, title: string): void => of(key).rename(key.id, title),
      /** `steer`: now, into the agent's present turn; else it waits for its end. */
      send: (key: SessionKey, text: string, steer: boolean): void => of(key).sendFromChat(key.id, text, steer),
      /** Whom a message to several agents can go to: each open project with agents that run. */
      receivers: (): Receivers[] => app.workspaces.all().map(({ root, ws }) => ({
        root, project: ws.name(),
        agents: app.sessions.of(root).runs().filter(({ state }) => RunState.isLive(state)).map(({ id, title, agent, state }) => ({ root, id, title, agent, waits: state === 'waiting' }))
      })).filter(({ agents }) => agents.length > 0),
      /** One message for each of these that still runs; how many get it. */
      broadcast(keys: SessionKey[], words: string): number {
        const live = keys.filter(({ root, id }) => RunState.isLive(app.sessions.run(root, id)?.state ?? 'stopped'))
        if (live.length === 0) throw new Error(text('session.none_running'))
        return [...new Set(live.map(({ root }) => root))].reduce((sum, root) => sum + app.sessions.of(root).broadcast(live.filter((key) => key.root === root).map(({ id }) => id), words), 0)
      },
      /** Answers a question or a permission by its Inbox item. */
      answer: (root: string, item: string, reply: string): void => app.sessions.of(root).answer(item, reply),
      allow: (key: SessionKey, request: string, yes: boolean): void => of(key).answerPermission(key.id, request, yes),
      editQueued: (key: SessionKey, message: number, text: string): boolean => of(key).editQueued(key.id, message, text),
      removeQueued: (key: SessionKey, message: number): boolean => of(key).removeQueued(key.id, message),
      moveQueued: (key: SessionKey, message: number, by: number): boolean => of(key).moveQueued(key.id, message, by),
      steerQueued: (key: SessionKey, message: number): void => of(key).steerQueued(key.id, message),
      resumeQueue: (key: SessionKey): void => of(key).resumeQueue(key.id),
      /** The whole queue goes in as one message. */
      sendAllQueued: (key: SessionKey): void => of(key).sendAllQueued(key.id),
      /** A message that the agent never showed. */
      sendAgain: (key: SessionKey, seq: number): void => of(key).sendAgain(key.id, seq),
      /** Ends the running turn, not the session. */
      interrupt: (key: SessionKey): Promise<void> => of(key).interrupt(key.id),
      /** Another agent goes on with the conversation, in a session of its own; its id. */
      handoff: (key: SessionKey, agent: AgentKind): Promise<string> => of(key).handoff(key.id, agent),
      switchAccount: (key: SessionKey, account: string | null): Promise<void> => of(key).switchAccount(key.id, account),
      setModel: (key: SessionKey, model: string) => of(key).setModel(key.id, model),
      setEffort: (key: SessionKey, effort: Effort) => of(key).setEffort(key.id, effort),
      setAccess: (key: SessionKey, access: Permission) => of(key).setAccess(key.id, access),
      setTeam: (key: SessionKey, team: string | null): void => of(key).setTeam(key.id, team),
      /** Goes on in the agent's own terminal, or out of it, with the same conversation. */
      switchWay: (key: SessionKey, inTerminal: boolean): void => of(key).switchWay(key.id, inTerminal),
      skipContinue: (key: SessionKey): void => of(key).skipContinue(key.id),
      /** The session on screen: what ends there counts as seen, and a sleeping one comes back. */
      look: (key: SessionKey | null): void => app.sessions.look(key, callingWindow())
    },
    live: {
      /** Every session of every open workspace, for the sidebar and Home. */
      work: snapshot<'all', Work[]>(() => app.sessions.work(), (_key, changed) => {
        const stops = [app.sessions.on('change', changed), app.workspaces.on('change', changed)]
        return () => stops.forEach((stop) => stop())
      }),
      /** One session, for the head of its page; null when it is gone. */
      run: snapshot<SessionKey, RunInfo | null>(({ root, id }) => app.sessions.run(root, id), (key, changed) => app.sessions.on('run', ({ root, id }) => {
        if (root === key.root && id === key.id) changed()
      })),
      /** What a session and those it handed work to used so far, itself first. Read from their records, so not at every word they say. */
      costs: snapshot<SessionKey, HelperCost[]>(costsOf, (key, changed) => {
        const soon = coalesce(changed, 0, COSTS_MS)
        const stop = app.sessions.on('change', ({ root }) => root === key.root && soon())
        return () => {
          stop()
          soon.cancel()
        }
      }),
      /** A session's chat: all of it first, then what was added or changed. */
      chat: stream<SessionKey, ChatState, ChatPatch>((key, send) => followChat(app, key, send))
    }
  }
}

type ChatPatch = Omit<ChatState, 'entries'> & ChatChange

/** Changes within this are sent together: an agent that writes changes its chat many times a second. */
const CHAT_MS = 40

function followChat(app: App, { root, id }: SessionKey, send: (update: { set: ChatState } | { patch: ChatPatch }) => void): () => void {
  const orchestrator = app.sessions.of(root)
  const first = orchestrator.chat(id)
  if (!first) throw new Error(`no session ${id}`)
  send({ set: { ...first, entries: [...first.entries] } })
  let revision = first.revision
  let timer: NodeJS.Timeout | null = null
  const next = (): void => {
    timer = null
    const [change, view] = [orchestrator.chatSince(id, revision), orchestrator.chat(id)]
    if (!change || !view) return
    revision = change.revision
    const { entries: _all, ...rest } = view
    send({ patch: { ...rest, ...change } })
  }
  const stop = app.sessions.on('chat', (changed) => {
    if (changed.root === root && changed.id === id) timer ??= setTimeout(next, CHAT_MS)
  })
  return () => {
    stop()
    if (timer) clearTimeout(timer)
  }
}
