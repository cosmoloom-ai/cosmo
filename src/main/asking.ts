import type { MissionQuestion } from '../shared/notices'
import { type Ask, toolKind } from '../shared/work'
import { text } from './text'

/** What a session asks, in one line: `Wants to run npm test`. */
export function askLine({ kind, tool, text: about }: Ask): string {
  const [first = ''] = about.split('\n', 1)
  if (kind !== 'permission') return first
  const does = toolKind(tool)
  return first && does !== 'tool' ? text(`ask.wants_${does}`, { what: first }) : text('ask.wants_tool', { tool: tool ?? '' })
}

/** What a mission waits for, in one line. `trouble`: why it stopped, in its own words. */
export function missionLine({ kind, step }: MissionQuestion, trouble: string | null = null): string {
  const why = kind === 'trouble' ? trouble?.trim().split('\n', 1)[0] : ''
  return why || text(`notices.mission_${kind}`, { step: step ?? '' })
}
