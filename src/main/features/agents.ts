import { asksToSignIn } from '../../core/agent_auth'
import * as integrations from '../../core/agent_integrations'
import { type AgentKind, ownAgents } from '../../core/providers'
import type { ViewMessage } from '../../core/term'
import type { AgentList, AgentOffer, AgentPage, AgentPatch, AgentRun, AgentRunState, AuthAction } from '../../shared/agents'
import type { SessionKey } from '../../shared/session'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'

/** The coding agents: choosing one, its settings, its accounts, and the commands that install it and sign it in. */
export const agentsFeature = (app: App) => {
  const { agents } = app
  const { runs } = agents
  /** The terminals on screen, to say what was read of them. */
  const viewers = new Map<string, { ack(seq: number): void }>()
  return {
    call: {
      checkAgain: (): Promise<void> => agents.checkAgain(),
      /** `picker`: only when the last answer is old. */
      listModels: (kind: AgentKind, why: 'picker' | 'forced'): Promise<void> => agents.listModels(kind, why),
      setDefault: (kind: AgentKind): void => agents.setDefault(kind),
      change: (kind: AgentKind, patch: AgentPatch): Promise<void> => agents.change(kind, patch),
      setKey: (kind: AgentKind, key: string): Promise<void> => agents.setKey(kind, key),

      /** Asks the protocol's registry. */
      offers: (): Promise<AgentOffer[]> => agents.offers(),
      addOffered: (id: string): Promise<AgentKind> => agents.addOffered(id),
      addOwn: (name: string, line: string): Promise<AgentKind> => agents.addOwn(name, line),
      removeOwn: (kind: AgentKind): Promise<void> => agents.removeOwn(kind),

      addAccount: (kind: AgentKind, label: string): Promise<string> => agents.addAccount(kind, label),
      renameAccount: (id: string, label: string): void => agents.renameAccount(id, label),
      useAccount: (kind: AgentKind, id: string | null): void => agents.useAccount(kind, id),
      removeAccount: (id: string): Promise<void> => agents.removeAccount(id),
      setAutoSwitch: (on: boolean): void => agents.setAutoSwitch(on),

      setIntegration(kind: AgentKind, on: boolean): void {
        const target = integrations.Target.forAgent(kind)
        if (target) integrations[on ? 'install' : 'uninstall'](target)
        agents.emit('change')
      },

      signIn: (kind: AgentKind, what: AuthAction, account: string | null): Promise<AgentRun> => runs.signIn(kind, what, account),
      install: (kind: AgentKind): AgentRun => runs.install(kind),
      runInput: (id: string, data: string | Uint8Array): void => runs.input(id, data),
      runType: (id: string): void => runs.type(id),
      runSeen: (id: string, seq: number): void => viewers.get(id)?.ack(seq),
      runEnd: (id: string): Promise<void> => runs.end(id)
    },
    live: {
      /** Every agent with what one can choose of it. */
      list: snapshot<'all', AgentList>(() => agents.list(), (_key, changed) => agents.follow(changed)),
      /** The names of those the user added, which no window knows by itself. */
      added: snapshot<'all', Record<string, string>>(() => Object.fromEntries(ownAgents.ownAgents().map(({ id, name }) => [id, name])), (_key, changed) => agents.on('change', changed)),
      page: snapshot<AgentKind, AgentPage>((kind) => agents.page(kind), (_kind, changed) => agents.follow(changed)),
      /** A session that cannot go on before the user signs its agent in. */
      wantsSignIn: snapshot<SessionKey, boolean>((key) => wantsSignIn(app, key), ({ root, id }, changed) => {
        const mine = (event: { root: string; id: string }): void => void (event.root === root && event.id === id && changed())
        const stops = [app.sessions.on('run', mine), app.sessions.on('chat', mine)]
        return () => stops.forEach((stop) => stop())
      }),
      run: snapshot<string, AgentRunState | null>((id) => runs.state(id), (id, changed) => runs.on('change', (at) => void (at === id && changed()))),
      runScreen: stream<string, null, ViewMessage>((id, send) => {
        const viewer = runs.attach(id, (message) => send({ patch: message }))
        viewers.set(id, viewer)
        return () => {
          viewers.delete(id)
          viewer.detach()
        }
      })
    }
  }
}

/** The end of the chat, or what an agent that stopped said last, asks for a sign-in. */
function wantsSignIn(app: App, { root, id }: SessionKey): boolean {
  const run = app.sessions.run(root, id)
  if (!run) return false
  const sessions = app.sessions.of(root)
  // Whatever was said after it means that it is over.
  const last = sessions.chat(id)?.entries.findLast(({ item }) => item.type !== 'status')?.item
  if (last?.type === 'error' && asksToSignIn(last.text)) return true
  if (run.state !== 'failed' && run.state !== 'done' && run.state !== 'stopped') return false
  return asksToSignIn(run.last_line) || asksToSignIn(sessions.terminal(id)?.lines().join('\n') ?? '')
}
