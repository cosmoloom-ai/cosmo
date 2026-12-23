import { added } from '../../session/diff'
import type { Emit } from '../../session/emit'
import { filled, items, number, text, type Json } from '../../session/json'
import { resultText, summarizeTool } from '../../session/tools'
import type { DiffHunk, DiffLine } from '../../session/types'

/** The key of an item in the chat: the same that Codex's own record of the session gives it. */
export const itemKey = (id: string): string => `codex:${id}`

/** Show an item of a turn that began, or is complete (`done`). Messages are shown elsewhere: they come piece by piece. */
export function showItem(out: Emit, item: Json, done: boolean): void {
  const id = text(item.id)
  switch (text(item.type)) {
    case 'commandExecution':
      out.toolCall(id, 'shell', commandText(item))
      if (done) out.result(id, text(item.aggregatedOutput), text(item.status) === 'completed' && number(item.exitCode) === 0)
      return
    case 'fileChange': {
      const changes = items(item.changes)
      out.toolCall(id, 'apply_patch', filesOf(item))
      changes.forEach((change, i) => out.diff(`diff:${id}:${i}`, text(change.path), changeHunks(change)))
      if (done) out.result(id, '', text(item.status) === 'completed')
      return
    }
    case 'mcpToolCall':
      out.toolCall(id, `${text(item.server)}.${text(item.tool)}`, summarizeTool(text(item.tool), item.arguments))
      if (done) out.result(id, filled(item.error?.message) ?? resultText(item.result?.content), text(item.status) === 'completed')
      return
    case 'dynamicToolCall':
      out.toolCall(id, text(item.tool), summarizeTool(text(item.tool), item.arguments))
      if (done) out.result(id, resultText(item.contentItems), text(item.status) === 'completed')
      return
    case 'webSearch':
      return simple(out, id, 'web_search', text(item.query), done)
    case 'imageView':
      return simple(out, id, 'view_image', text(item.path), done)
    case 'imageGeneration':
      return simple(out, id, 'image_generation', text(item.revisedPrompt), done)
    case 'collabAgentToolCall':
      out.toolCall(id, text(item.tool), text(item.prompt))
      if (done) out.result(id, '', text(item.status) === 'completed')
  }
}

function simple(out: Emit, id: string, name: string, about: string, done: boolean): void {
  out.toolCall(id, name, about)
  if (done) out.result(id, '', true)
}

/** The files a change is about. */
export const filesOf = (item: Json): string => items(item.changes).map((change) => text(change.path)).join(', ')

/** A command without the shell Codex runs it in: `/bin/zsh -lc 'git status'` is `git status`. */
export function commandText({ command, commandActions }: Json): string {
  const actions = items(commandActions)
  if (actions.length === 1 && filled(actions[0]!.command)) return text(actions[0]!.command)
  const whole = text(command)
  const inside = /^\S*sh -\w*c (.+)$/s.exec(whole)?.[1]
  if (inside?.startsWith("'") && inside.endsWith("'")) return inside.slice(1, -1).replaceAll(`'\\''`, "'")
  return inside ?? whole
}

/** What a change does to its file: a new or deleted file's text, or a unified diff. */
export function changeHunks({ kind, diff }: Json): DiffHunk[] {
  const shown = text(diff)
  if (text(kind?.type) === 'add') return added(shown)
  if (text(kind?.type) === 'delete') return added(shown).map((hunk) => ({ ...hunk, lines: hunk.lines.map((line) => ({ ...line, kind: 'removed' })) }))
  return unified(shown)
}

const KINDS: Record<string, DiffLine['kind']> = { '+': 'added', '-': 'removed', ' ': 'context' }

function unified(diff: string): DiffHunk[] {
  const found: DiffHunk[] = []
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) found.push({ header: line, lines: [] })
    else if (found.length > 0 && KINDS[line[0]!]) found.at(-1)!.lines.push({ kind: KINDS[line[0]!]!, text: line.slice(1) })
  }
  return found
}
