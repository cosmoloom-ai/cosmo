import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, updateJson } from '../store'
import { fields, list, optStr, str, strs } from '../util/fields'
import { isOwn, slugOf } from './catalog'
import type { AgentKind, OwnAgent, OwnKind } from './types'

// Agents that the user added: anything that speaks the Agent Client Protocol, by the command that makes it do so (`agents.json`). They
// stand beside those of the catalogue, and Cosmo is always connected to them: how their terminal works nobody told it.

/** One that cannot be read costs only itself; it stays in the file. */
function agentFrom(raw: unknown): OwnAgent | null {
  try {
    const f = fields(raw)
    const [id, offer] = [str(f.id, ''), fields(f.offer)]
    const command = str(f.command, '')
    if (!isOwn(id) || !command) return null
    return {
      id,
      name: str(f.name, '') || slugOf(id),
      command,
      args: strs(f.args),
      env: Object.entries(fields(f.env)).filter((one): one is [string, string] => typeof one[1] === 'string'),
      homepage: str(f.homepage, ''),
      offer: optStr(offer.id) === null ? null : { id: str(offer.id), version: str(offer.version, '') }
    }
  } catch {
    return null
  }
}

/** Over `before`, the entry it was read from: what a newer Cosmo wrote there stays. */
function toJson({ env, offer, ...agent }: OwnAgent, before: Record<string, unknown>): object {
  const { env: _env, offer: _offer, ...more } = before
  return { ...more, ...agent, ...(env.length > 0 && { env: Object.fromEntries(env) }), ...(offer && { offer }) }
}

/** The entries as they were read. */
interface ListFile {
  agents: unknown[]
}
const fileFrom = (raw: unknown): ListFile => {
  const f = fields(raw)
  return { ...f, agents: list(f.agents, (agent) => agent) }
}
const isFor = (id: string) => (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && 'id' in raw && raw.id === id

const file = (): string => path.join(configDir(), 'agents.json')
/** Asked for at every look at an agent: read once, and again after a change here. */
let known: { file: string; agents: readonly OwnAgent[] } | null = null

export function ownAgents(): readonly OwnAgent[] {
  if (known?.file !== file()) known = { file: file(), agents: readJson(file(), fileFrom).agents.map(agentFrom).filter((agent) => agent !== null) }
  return known!.agents
}

export const ownAgent = (id: string): OwnAgent | undefined => ownAgents().find((agent) => agent.id === id)

/** Puts an agent on the list, in the place of the one with its id. */
export const keepAgent = (agent: OwnAgent): void => change((agents) => {
  const at = agents.findIndex(isFor(agent.id))
  return at < 0 ? [...agents, toJson(agent, {})] : agents.with(at, toJson(agent, agents[at] as Record<string, unknown>))
})

export const forgetAgent = (id: AgentKind): void => change((agents) => agents.filter((one) => !isFor(id)(one)))

function change(edit: (agents: unknown[]) => unknown[]): void {
  updateJson(file(), fileFrom, (all) => void (all.agents = edit(all.agents)))
  known = null
}

/** A free id for an agent called `name`. */
export function idFor(name: string): OwnKind {
  const slug = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'agent'
  for (let n = 1; ; n++) {
    const id: OwnKind = `own:${n === 1 ? slug : `${slug}-${n}`}`
    if (!ownAgent(id)) return id
  }
}
