import type { AgentKind } from '../../core/providers'
import { CATALOGUE, slugOf } from '../../core/providers/catalog'

/** Those of the agents that the user added; the window has them before its first picture. */
let added: Readonly<Record<string, string>> = {}
export const setAddedNames = (names: Readonly<Record<string, string>>): void => void (added = names)

/** What an agent is called. One that the user took off the list again goes by the name in its id. */
export const agentName = (kind: AgentKind): string => CATALOGUE.get(kind)?.name ?? added[kind] ?? slugOf(kind)
