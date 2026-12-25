import fsp from 'node:fs/promises'
import type { ProviderSettings } from '../config'
import { Link, PASSING } from '../link/link'
import { type AcpServer, OWN_NAME } from '../mcp/launch'
import type { Connection, Env, Launch } from '../providers'
import { choice } from '../providers/launch'
import { readerWithSettings } from '../session'
import * as term from '../term'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Run } from './run'
import type { Sessions } from './sessions'
import type { Plan } from './start'

/** What a session that may hand work over is to know, where the agent does not read what Cosmo's server says of itself. */
const DIVIDES = `This session runs in Cosmo. When work is to be divided among agents, always use the tool \`delegate_task\` of the MCP server \`${OWN_NAME}\`, never a subagent tool of your own.`

/** The command that starts an agent Cosmo is connected to. `servers`: the arguments for its MCP servers. */
export function connectedCommand({ protocol, program, args }: Connection, launch: Launch, servers: readonly string[], isOwn = false): [program: string, args: string[]] {
  // The user's own arguments are for the command as Cosmo starts it: of Claude, and of an agent that has no other.
  const more = protocol === 'claude' || isOwn ? launch.args : protocol === 'codex' ? servers : []
  return [program ?? launch.program, [...args, ...more]]
}

/** Start the agent of `run` and open its session. Its first message goes once that is there. */
export async function connect(
  sessions: Sessions,
  run: Run,
  plan: Plan & { connection: Connection; servers: AcpServer[]; own_server: boolean },
  settings: ProviderSettings,
  [program, args]: [string, string[]],
  env: Env,
  meta: Record<string, unknown>
): Promise<void> {
  const { info, proc } = run
  const { connection, servers, own_server, seat, resume, prompt } = plan
  if (resume === null) info.session = plan.fresh
  else await readRest(sessions, run, settings)
  const [before] = run.source
  run.source = [null, 0]
  sessions.claim(run, before)
  run.way = 'connected'
  proc.opens_turn = prompt !== ''
  proc.first_text = prompt || null
  proc.first_seq = run.shown_in
  run.shown_in = null
  Object.assign(info, { starting: true, screen_prompt: false })

  const { protocol, modes } = connection
  const wire = await term.spawnWire(run.id, meta, program, args, info.cwd, env, PASSING[protocol])
  const link = (proc.link = new Link(protocol, wire))
  // Stopped while it started.
  if (proc.cancelled.signal.aborted) return link.kill()
  const { model, level } = choice(seat.agent, settings, seat.model, seat.effort)
  const rules = info.parent === null && own_server ? DIVIDES : null
  link.open({ cwd: info.cwd, resume, model, effort: level, access: seat.permission, modes, folders: plan.folders, servers, own_server, rules, own_key: settings.auth === 'api_key' })
}

/** What an earlier process wrote in its terminal and nobody has read yet belongs into the chat. */
async function readRest({ claimed }: Sessions, run: Run, settings: ProviderSettings): Promise<void> {
  const [source, offset] = run.source
  if (source === null || run.way === 'connected' || (await fsp.stat(source).catch(() => null)) === null) return
  const { cwd, started, session } = run.info
  const reader = readerWithSettings(settings, { cwd, started, session, source, offset, hooks: null, claimed, home: null })
  if (!reader) return
  // Its turns are long over: only what was said counts.
  reader.start((ops) => run.chat.apply(ops))
  await reader.finish().catch((e: unknown) => logWarn(`reading ${source}: ${reason(e)}`))
  reader.stop()
}
