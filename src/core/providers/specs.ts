import { CATALOGUE, isOwn, ownSpec, slugOf } from './catalog'
import { ownAgent, ownAgents } from './own_agents'
import type { AgentKind, AgentSpec, OwnKind } from './types'

// The agents of the catalogue together with those the user added. Only for the core and the main process: it reads `agents.json`.

/** Every agent, in the order pickers show them: those of the catalogue, then the user's own. */
export const agentKinds = (): AgentKind[] => [...CATALOGUE.keys(), ...ownAgents().map(({ id }) => id)]

/** Whether `id` names an agent, if only one the user has taken off the list again. */
export const isAgent = (id: unknown): id is AgentKind => typeof id === 'string' && (CATALOGUE.has(id as AgentKind) || isOwn(id))

/** The user took it off the list; its conversations are there still. */
export const isGone = (kind: AgentKind): boolean => isOwn(kind) && !ownAgent(kind)

/** What is known about `kind`. One of the user's that is gone goes by the name in its id, and is not started (`isGone`). */
export const specOf = (kind: AgentKind): AgentSpec =>
  CATALOGUE.get(kind) ?? ownSpec(ownAgent(kind) ?? { id: kind as OwnKind, name: slugOf(kind), command: slugOf(kind), args: [], homepage: '' })
