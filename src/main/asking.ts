import { type Ask, toolKind } from '../shared/work'
import { text } from './text'

/** What a session asks, in one line: `Wants to run npm test`. */
export function askLine({ kind, tool, text: about }: Ask): string {
  const [first = ''] = about.split('\n', 1)
  if (kind !== 'permission') return first
  const does = toolKind(tool)
  return first && does !== 'tool' ? text(`ask.wants_${does}`, { what: first }) : text('ask.wants_tool', { tool: tool ?? '' })
}
