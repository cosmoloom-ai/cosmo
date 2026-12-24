import fs from 'node:fs'
import { ask, askAndPrint, call, patience } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { readParams, type Read } from './panes'
import { folderOf } from './paths'
import { until } from './terminals'

interface Agent {
  id: string
  handle: string
  name: string | null
  status: string
  state: string
  live: boolean
  kind: string
  title: string
}

/** The agents whose command is on this computer. */
export async function installed(c: Context): Promise<void> {
  const [{ AppConfig }, { AgentKind }, { installedAgents }] = await Promise.all([
    import('../core/config'),
    import('../core/providers'),
    import('../core/providers/detect')
  ])
  const config = AppConfig.load()
  const all = (await installedAgents(config)).map((kind) => ({
    id: AgentKind.id(kind),
    name: AgentKind.label(kind),
    command: AppConfig.provider(config, kind).command
  }))
  c.answer(all, () => all.forEach(({ id, name }) => c.say(`${id}\t${name}`)))
}

export async function list(c: Context): Promise<void> {
  const answer: { agents: Agent[] } = await call(c, 'agent.list', {})
  c.answer(answer, () => {
    if (answer.agents.length === 0) c.say('No agent sessions.')
    for (const a of answer.agents) c.say(`${a.id}  ${a.handle}  ${a.status}  ${a.kind}  ${a.title}${a.name ? ` (${a.name})` : ''}`)
  })
}

export async function show(c: Context, { words: [id] }: Words): Promise<void> {
  c.printFields(await call(c, 'agent.show', { id }))
}

/** With one of the reading flags the text as the terminal has it, else its last lines. */
export async function read(c: Context, a: Words & Read & { limit: number | null }): Promise<void> {
  const [agent] = a.words
  if (a.source !== null || a.lines !== null || a.format !== null || a.ansi) {
    const { text } = await ask(c, 'agent.read', { agent, ...readParams(a) })
    c.text(text)
    return
  }
  const answer: { lines: string[] } = await call(c, 'agent.read', { id: agent, limit: a.limit })
  c.answer(answer, () => answer.lines.forEach((line) => c.say(line)))
}

export async function send(c: Context, { words: [id, ...words] }: Words): Promise<void> {
  await call(c, 'agent.send', { id, text: textOf(words) })
  c.done()
}

function textOf(words: string[]): string {
  const text = words.join(' ')
  if (!text.trim()) throw new Usage()
  return text
}

const IDLE = ['idle', 'done', 'failed', 'stopped', 'waiting']

interface Wait extends Words {
  for: string | null
  timeoutMs: number | null
  until: string[]
  timeout: number | null
}

/** `--for` waits for one of our words, `--until` (a script) for a status; the script gets the agent back. */
export async function wait(c: Context, a: Wait): Promise<void> {
  const [agent] = a.words
  if (a.until.length > 0 || a.timeout !== null) {
    await askAndPrint(c, 'agent.wait', { agent, until: a.until, timeout_ms: a.timeout }, patience(a.timeout))
    return
  }
  const what = choice('--for', a.for ?? 'idle', ['idle', 'done'])
  await until(a.timeoutMs ?? 600_000, async () => {
    const { live, state }: Agent = await call(c, 'agent.show', { id: agent })
    return (what === 'done' ? !live : IDLE.includes(state)) ? 0 : 500
  })
  c.done()
}

export async function focus(c: Context, { words: [id] }: Words): Promise<void> {
  await call(c, 'agent.focus', { id })
  c.done()
}

export async function stop(c: Context, { words: [id] }: Words): Promise<void> {
  await call(c, 'agent.stop', { id })
  c.done()
}

interface Start extends Words {
  tail: string[]
  kind: string | null
  name: string | null
  pane: string | null
  cwd: string | null
  prompt: string | null
  team: string | null
  timeout: number | null
}

/** `start <name> --kind KIND`, `start <kind> --name NAME`, or `start <kind>`. What follows `--` goes to the agent's command. */
export async function start(c: Context, a: Start): Promise<void> {
  const word = a.words[0]!
  if (a.kind !== null && a.name !== null) throw new Usage()
  if (a.timeout !== null && (a.timeout <= 3000 || a.timeout > 300_000)) throw new Usage('--timeout is more than 3000 and at most 300000')
  const params = {
    name: a.name ?? word,
    kind: a.kind ?? word,
    terminal: a.pane,
    cwd: a.cwd === null ? null : folderOf(a.cwd),
    prompt: a.prompt,
    team: a.team,
    args: a.tail,
    timeout_ms: a.timeout
  }
  await askAndPrint(c, 'agent.start', params, patience(a.timeout ?? 30_000))
}

export const get = (c: Context, { words: [agent] }: Words): Promise<void> => askAndPrint(c, 'agent.get', { agent })

export async function rename(c: Context, a: Words & { clear: boolean }): Promise<void> {
  const [agent, name] = a.words
  if (name === undefined && !a.clear) throw new Usage()
  await askAndPrint(c, 'agent.rename', { agent, name: a.clear ? null : name })
}

export async function prompt(c: Context, a: Words & { wait: boolean; until: string[]; timeout: number | null }): Promise<void> {
  const [agent, ...words] = a.words
  if (a.until.length > 0 && !a.wait) throw new Usage('--until goes with --wait')
  const params = { agent, text: textOf(words) }
  if (a.wait) await askAndPrint(c, 'agent.prompt', { ...params, wait: { until: a.until, timeout_ms: a.timeout } }, patience(a.timeout))
  else await askAndPrint(c, 'agent.prompt', params)
}

export async function sendKeys(c: Context, { words: [agent, ...keys] }: Words): Promise<void> {
  await ask(c, 'agent.input', { agent, keys })
}

/** Why the agent's state is what it is: from the running app, or for a screen saved in a file. */
export async function explain(c: Context, a: Words & { file: string | null; agent: string | null; verbose: boolean }): Promise<void> {
  const [agent] = a.words
  const detect = await import('../core/detect')
  let explanation
  if (a.file !== null) {
    if (a.agent === null) throw new Usage('cosmo agent explain --file needs --agent LABEL')
    const { lookup } = await import('../core/foreground')
    explanation = detect.explain(lookup(a.agent) ?? a.agent, { text: readText(a.file), title: '', progress: '' })
  } else {
    if (a.agent !== null) throw new Usage('--agent goes with --file')
    if (agent === undefined) throw new Usage()
    explanation = await ask(c, 'agent.explain', { agent })
  }
  c.answer(explanation, () => c.say(detect.explainText(explanation, a.verbose)))
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    throw new Error(`cannot read ${file}`, { cause: e })
  }
}

interface Rules {
  dir: string
  agents: { agent: string; origin: string; revision: string | null; warning: string | null }[]
}

export async function manifests(c: Context, a: { reload: boolean }): Promise<void> {
  const rules: Rules = await ask(c, 'detect.rules', { reload: a.reload })
  c.answer(rules, () => {
    c.say(`local rule files: ${rules.dir}`)
    for (const r of rules.agents) c.say(`${r.agent}\t${r.origin}\t${r.revision ?? '-'}${r.warning ? `  (${r.warning})` : ''}`)
  })
}
