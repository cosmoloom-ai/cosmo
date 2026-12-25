import { added, hunks } from '../../session/diff'
import type { Emit } from '../../session/emit'
import { filled, items, number, text, type Json } from '../../session/json'
import { OWN_NAME } from '../../mcp/launch'
import { permissionDetail, summarizeTool, toolDiff } from '../../session/tools'
import type { LeftCommand } from '../../session/types'

/** A tool call of an ACP agent, put together from the updates about it. */
export interface AcpTool {
  name: string
  title: string
  input: Json | null
  file: string | null
}

const KINDS: Record<string, string> = {
  read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Shell', fetch: 'Fetch', think: 'Think'
}

/** What `update` says of a call, on top of what was known. */
export function toolWith(known: AcpTool | undefined, update: Json): AcpTool {
  const input = update.rawInput
  const isInput = typeof input === 'object' && input !== null && Object.keys(input).length > 0
  const title = filled(update.title) ?? known?.title ?? ''
  return {
    name: filled(update.name) ?? known?.name ?? KINDS[text(update.kind)] ?? (title || 'tool'),
    title,
    input: isInput ? input : (known?.input ?? null),
    file: filled(items(update.locations)[0]?.path) ?? known?.file ?? null
  }
}

/** What a call is about, on one line. */
export function subject({ name, title, input, file }: AcpTool): string {
  const said = input ? summarizeTool(name, input) : ''
  if (said && !said.startsWith('{')) return said
  return (title === name ? '' : title) || (file ?? said)
}

/** What a permission question about it is about, in full. */
export function detail(tool: AcpTool): string {
  const said = tool.input ? permissionDetail(tool.name, tool.input) : ''
  return said || subject(tool) || tool.title
}

/** Show the changes a call makes to files: the ones it shows, or those its input tells. */
export function showChanges(out: Emit, id: string, { name, input }: AcpTool, update: Json): void {
  const shown = items(update.content).filter((part) => text(part.type) === 'diff')
  shown.forEach((part, i) => {
    const before = part.oldText
    const change = typeof before === 'string' && before !== '' ? hunks(before, text(part.newText)) : added(text(part.newText))
    if (change.length > 0) out.diff(`diff:${id}:${i}`, text(part.path), change)
  })
  if (shown.length > 0 || !input) return
  const change = toolDiff(name, input)
  if (change) out.diff(`diff:${id}:0`, change.file, change.hunks)
}

/** A tool of Cosmo's own server, which allows no more than the session may do: Claude Code does not ask for them either. */
export const isOwnTool = ({ rawInput }: Json): boolean => text(rawInput?.ServerName) === OWN_NAME

/** The command that a call which is over left running: such an agent (OpenCode) tells its process. */
export function leftBy(tool: AcpTool, { rawOutput }: Json): LeftCommand | null {
  const pid = number(rawOutput?.metadata?.pid)
  return pid > 0 && text(rawOutput?.metadata?.status) === 'running' ? { title: subject(tool), pid } : null
}

/** What a call gave: the text it shows, else what the tool itself returned. */
export function outputOf(update: Json): string {
  const shown = items(update.content).filter((part) => text(part.type) === 'content').map((part) => text(part.content?.text))
  const raw = update.rawOutput
  return shown.filter(Boolean).join('\n') || text(raw) || text(raw?.output) || text(raw?.error)
}
