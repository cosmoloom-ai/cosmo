import * as hooks from '../core/agent_integrations'
import { Usage } from './command'
import type { Context, Words } from './context'

const { Target } = hooks

function target(name: string): hooks.Target {
  const found = Target.parse(name)
  if (!found) throw new Usage(`unknown integration \`${name}\`: use pi, opencode, kilo, kimi or grok`)
  return found
}

const WORDS = { no_agent: 'agent not found', missing: 'not installed', installed: 'installed' }

export function status(c: Context, a: Words & { outdatedOnly: boolean }): void {
  const rows = (a.words.length ? a.words.map(target) : Target.all())
    .map((agent) => ({ agent, state: hooks.status(agent) }))
    .filter(({ state }) => !a.outdatedOnly || state.kind === 'outdated')
    .map(({ agent, state }) => ({
      agent,
      status: state.kind === 'outdated' ? `outdated (v${state.installed})` : WORDS[state.kind],
      version: hooks.VERSION,
      path: Target.mainFile(agent),
      reports_state: Target.reportsState(agent)
    }))
  c.answer(rows, () => rows.forEach((row) => c.say(`${row.agent}\t${row.status}\t${row.path}`)))
}

export function install(c: Context, { words: [name] }: Words): void {
  for (const file of hooks.install(target(name!))) c.say(`wrote ${file}`)
}

export function uninstall(c: Context, { words: [name] }: Words): void {
  const changed = hooks.uninstall(target(name!))
  if (changed.length === 0) c.say('nothing to remove')
  for (const file of changed) c.say(`removed ${file}`)
}
