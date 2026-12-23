import { AgentKind } from '../providers'

const plain = (name: string): string => name.toLowerCase().replace(/[-_ ]/g, '')

/** An agent by its id, name or catalogue id; case, `-`, `_` and spaces do not matter. */
export function agentByName(name: string): AgentKind | null {
  const wanted = plain(name)
  if (wanted === 'claude') return 'claude_code'
  return AgentKind.all().find((kind) => [kind, AgentKind.label(kind), AgentKind.spec(kind).catalog_id].some((known) => plain(known) === wanted)) ?? null
}
