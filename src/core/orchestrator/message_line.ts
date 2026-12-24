import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AppConfig } from '../config'
import { resolve } from '../process'
import { AgentKind, resolveCommand } from '../providers'
import type { Run } from './run'
import type { Sessions } from './sessions'

/** Bytes of a message that goes to the agent as it is; a longer one goes through a file. */
const LONGEST_LINE = 1000

/**
 * A message as one prompt line: short single-line text as it is, anything else through a file. Text goes through a file too when
 * the agent would get it in a batch file's arguments.
 */
export function messageLine(sessions: Sessions, run: Run, text: string): string {
  if (!text.trim()) return ''
  if (!text.includes('\n') && Buffer.byteLength(text) <= LONGEST_LINE && fitsArgv(sessions.config, run.info.agent)) return text
  const file = path.join(sessions.ws.store.runsDir(), `${run.id}.message-${randomUUID()}.md`)
  try {
    fs.writeFileSync(file, text)
    return `Read the message from the user at ${file} and follow it.`
  } catch {
    return text.replaceAll('\n', ' ')
  }
}

/**
 * Whether the user's text may go in the agent's arguments. Not on Windows when its command is a batch file Cosmo cannot see
 * through (a `.cmd` that is no known npm shim): cmd.exe reads its arguments again, so `&`, `|`, `%VAR%` in a message would run as
 * commands. What the agent gets typed is never in them.
 */
function fitsArgv(config: AppConfig, agent: AgentKind): boolean {
  if (process.platform !== 'win32' || AgentKind.spec(agent).prompt.kind === 'type') return true
  return !resolve(resolveCommand(AppConfig.provider(config, agent))).batch
}
