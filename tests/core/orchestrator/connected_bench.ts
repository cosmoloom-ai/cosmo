import { folder, program, read } from '../util/sandbox'
import path from 'node:path'
import { eventually, itemsOf, open, settings, stateOf } from './bench'
import { connectedScript } from './connected_agent'
import { AppConfig } from '../../../src/core/config'
import { type Orchestrator, RunSpec } from '../../../src/core/orchestrator'

// Agents that Cosmo is connected to, one for each language: they have to behave alike.
export const AGENTS = ['claude_code', 'codex', 'antigravity'] as const
type Kind = (typeof AGENTS)[number]

export const configured = (mood = ''): AppConfig => {
  const config = settings(program(`speaker${mood}`, connectedScript(mood)))
  for (const kind of AGENTS) AppConfig.providerMut(config, kind).in_terminal = false
  return config
}

export const spec = (agent: Kind, prompt: string, more: Partial<RunSpec> = {}): RunSpec => {
  const base = RunSpec.default()
  return { ...base, title: 'c', prompt, plain: true, ...more, seat: { ...base.seat, agent, ...more.seat } }
}
export const start = async (agent: Kind, prompt: string, mood = '', more: Partial<RunSpec> = {}): Promise<{ o: Orchestrator; id: string }> => {
  const o = await open(folder('ws'), configured(mood))
  return { o, id: o.start(spec(agent, prompt, more)) }
}
export const heard = (o: Orchestrator): any[] => read(path.join(o.workspace.root, 'heard.jsonl')).trim().split('\n').map((line) => JSON.parse(line))
export const texts = (o: Orchestrator, id: string, type: string): string[] => itemsOf(o, id).flatMap((item) => (item.type === type && 'text' in item ? [item.text] : []))
export const says = (o: Orchestrator, id: string): string[] => texts(o, id, 'agent_text')
export const resting = (o: Orchestrator, id: string) => eventually(() => stateOf(o, id)).toBe('idle')
