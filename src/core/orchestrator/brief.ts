import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AppConfig } from '../config'
import type { Crew } from '../crew'
import * as manifest from '../manifest'
import * as memory from '../memory'
import * as plugins from '../plugins'
import { resolve } from '../process'
import { AgentKind, resolveCommand } from '../providers'
import * as screens from '../screens'
import { listing, Skill } from '../skills'
import { inside } from '../util/paths'
import type { Workspace } from '../workspace'
import type { Run } from './run'
import type { Sessions } from './sessions'
import type { RunSpec } from './types'

/** For the agents of a mission: the driver splits, starts and waits, so they need no more than this. */
const TALKING_IN_MISSION = `
## Asking
Only when you cannot go on without a decision that is not yours: \`cosmo ask --wait "question"\`. When it returns with "no message yet", \
call it again. \`cosmo help\` lists what else is there, such as a browser to look at a page (\`cosmo browser\`).
`

const TALKING = `
## Talking to the user and other agents
Use the \`cosmo\` command: \`cosmo ask --wait "question"\`, \`cosmo send <role> "message"\`, \`cosmo spawn <role> "task"\`, \`cosmo wait\`, \
\`cosmo done "summary"\`. \`cosmo wait\` and \`cosmo ask --wait\` return after a short while with "no message yet": call them again, or end your \
turn — Cosmo delivers new messages and answers to you as a new prompt. \
Never guess a decision that belongs to the user. Always finish with \`cosmo done\`; when you could not do the work, with \
\`cosmo done --failed "why"\`.
`

/**
 * Write the full brief of a run to its file; the agent's prompt is one line that points at it, so that argument limits, quoting
 * and line breaks are never a problem.
 */
export function writeBrief(sessions: Sessions, run: Run, spec: RunSpec, followUp: string | null): string {
  const file = path.join(sessions.ws.store.runsDir(), `${run.id}.prompt.md`)
  fs.writeFileSync(file, briefText(sessions, run, spec, followUp))
  return `Read the Cosmo task brief at ${file} and follow it.`
}

/** The brief itself, for an agent that takes a message of any length. */
export function briefText(sessions: Sessions, run: Run, spec: RunSpec, followUp: string | null): string {
  const { ws } = sessions
  const { seat } = spec
  const crew = sessions.crewOf(spec)
  const parts = [`# Cosmo run ${run.id}\n\nYou are the \`${seat.role}\` agent (${AgentKind.label(seat.agent)}) in the workspace \`${ws.name()}\`.\n`]
  if (crew) parts.push(`You belong to the crew "${crew.name}".\n`, spec.is_leader ? leading(crew) : '')
  const about = `${spec.title}\n${spec.prompt}`
  parts.push(...standing(ws, { instructions: seat.instructions, task: about, followUp, cwd: run.info.cwd, inMission: spec.mission !== null }).map(({ text }) => text))
  parts.push(spec.mission ? TALKING_IN_MISSION : TALKING, `\n## Task: ${spec.title}\n\n${spec.prompt}\n`)
  if (followUp !== null) {
    parts.push(
      `\n## Follow-up from the user\nYou worked on this task before in this folder (see the files and git history). Now:\n\n${followUp.trim()}\n`
    )
  }
  return parts.join('')
}

/** What an agent is told besides its task. */
export interface Standing {
  part: 'instructions' | 'memory' | 'rules' | 'screens' | 'skills'
  text: string
}

/**
 * What every agent of a workspace is told: its standing instructions, the shared memory, and the rules, screens and skills that matter
 * for its task. An agent of a mission has its part cut out already: of the skills it hears only of the user's and the plugins' own.
 */
export function standing(
  ws: Workspace,
  { instructions, task, followUp = null, cwd = ws.root, inMission = false }: { instructions: string; task: string; followUp?: string | null; cwd?: string; inMission?: boolean }
): Standing[] {
  const { store } = ws
  const parts: Standing[] = []
  if (instructions.trim()) parts.push({ part: 'instructions', text: `\n## Standing instructions\n${instructions.trim()}\n` })
  parts.push({ part: 'memory', text: `\n## Shared memory\n${memory.promptPreamble(store)}\n` })
  // Only the rules of the projects the task touches.
  const rules = manifest.promptSection(store, task)
  if (rules !== null) parts.push({ part: 'rules', text: `\n${rules}\n` })
  // A UI task gets the designed screens as its specification.
  const designs = screens.agentBrief(store, `${task}\n${followUp ?? ''}`)
  if (designs !== null) parts.push({ part: 'screens', text: `\n${designs}` })
  const skills = plugins.activeSkills(store).filter(({ source }) => !inMission || source.kind !== 'built_in')
  if (skills.length > 0) {
    // A worktree does not have the workspace's own `.cosmo`.
    const file = (skill: Skill): string => {
      const hint = Skill.pathHint(skill, ws.root)
      return inside(cwd, ws.root) ? hint : path.resolve(ws.root, hint)
    }
    parts.push({ part: 'skills', text: `\n## Skills\n${listing(skills, file)}` })
  }
  return parts
}

function leading({ members }: Crew): string {
  if (members.length === 0) return ''
  const list = members.map((m) => `- \`${m.role}\` — ${AgentKind.label(m.agent)} ${m.model === 'default' ? '' : m.model}\n`)
  return `\nYou lead it. Members you can delegate to:\n${list.join('')}
Split the task, start members with \`cosmo spawn <role> "<task>"\`, wait for their reports with \`cosmo wait\` (or end your turn: their \
reports are delivered to you as a new message), integrate, then report with \`cosmo done\`.\n`
}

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
