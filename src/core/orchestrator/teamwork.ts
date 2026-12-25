import type { AppConfig } from '../config'
import { AgentKind } from '../providers'
import { ANYONE, type Member, Team } from '../teams'
import type { Run } from './run'

/** Told when the user takes the team away again. */
export const WORKS_ALONE = '<how_to_work>\nFrom now on do the work yourself: hand parts over only when the user asks for it.\n</how_to_work>'

/** What a member that only looks is told besides. */
const ONLY_LOOKS = 'Change no files. Answer with what you found, the most important first, each with its file and line.'

/**
 * What the agent of a session with a team is told about dividing its work, with a message and unseen; empty: it works as usual.
 * The lead decides itself what is worth handing over. How it is done well stands in the description of the tool, for every session.
 */
export function howToWork(config: AppConfig, { info, spec }: Pick<Run, 'info' | 'spec'>): string {
  if (info.parent !== null || spec.team === null || !config.cosmo_mcp_server) return ''
  const team = Team.find(config.teams, spec.team)
  if (team === null && spec.team !== ANYONE) return ''
  return `<how_to_work>
You lead this task and may divide it with \`delegate_task\`, the way its description says. A small task, or one whose parts hang together, you do alone: that is faster and cheaper.${team === null ? '' : teamText(team)}
</how_to_work>`
}

function teamText({ members, rounds }: Team): string {
  if (members.length === 0) return ''
  const line = ({ role, does, seat, looks }: Member): string => `- ${role}${seat === null ? '' : ` (${AgentKind.label(seat.agent)})`}: ${does.trim() || role}${looks ? ' Only looks.' : ''}`
  return `
Your team; \`to\` in delegate_task takes the name. Use whom the task needs, not everybody:
${members.map(line).join('\n')}${members.some(({ looks }) => looks) ? `\nWhoever only looks comes last. ${rounds === 0 ? 'What it finds you correct yourself.' : `What it finds goes back with \`task_send\` to who wrote it, at most ${rounds === 1 ? 'once' : `${rounds} times`}.`}` : ''}`
}

/** What a member is told with its first task, unseen. */
export const partOf = ({ role, does, looks }: Member): string => {
  const words = [does.trim(), looks ? ONLY_LOOKS : ''].filter(Boolean).join(' ')
  return words && `\n\n<your_role name="${role}">\n${words}\n</your_role>`
}
