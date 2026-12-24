import { AgentKind } from '../providers'
import { bool, fields, list, num, oneOf, optStr, str, strs } from '../util/fields'
import type { Fields } from '../util/fields'
import type { QueuedMessage } from './chat'
import type { ChatItem, ContextUsage, DiffHunk, PermissionState, PlanStep } from './types'

// A chat as it is saved, read by any version.

/** `{ id, text }` items, or the plain texts saved before queued messages had ids (they get ids after the saved ones). */
export function queueFrom(raw: unknown): QueuedMessage[] {
  if (!Array.isArray(raw)) return []
  let last = Math.max(0, ...raw.map((q) => (typeof q === 'string' ? 0 : num(fields(q).id, 0))))
  return raw.map((q) => (typeof q === 'string' ? { id: ++last, text: q } : { id: num(fields(q).id, 0), text: str(fields(q).text, '') }))
}

export function usageFrom(f: Fields): ContextUsage {
  const n = (key: string): number => num(f[key], 0)
  return { model: str(f.model, ''), input: n('input'), cache_read: n('cache_read'), cache_write: n('cache_write'), output: n('output'), window: n('window') }
}

const STATES = ['pending', 'allowing', 'denying', 'allowed', 'denied', 'answered', 'expired'] as const

/** A saved item. A state of a newer version reads as a settled one; an item of a kind that is not known here is null. */
export function itemFrom(f: Fields): ChatItem | null {
  const s = (key: string): string => str(f[key], '')
  const state = (): PermissionState => oneOf(f.state, STATES, 'answered')
  switch (f.type) {
    case 'user_message':
    case 'agent_text':
    case 'thinking':
    case 'status':
    case 'error':
      return { type: f.type, text: s('text') }
    case 'tool_call':
      return {
        type: 'tool_call', id: s('id'), name: s('name'), input: s('input'), output: optStr(f.output),
        status: oneOf(f.status, ['running', 'ok', 'error'], 'ok')
      }
    case 'diff':
      return { type: 'diff', file: s('file'), hunks: list(f.hunks, hunkFrom) }
    case 'plan':
      return { type: 'plan', steps: list(f.steps, stepFrom) }
    case 'permission_request':
      return { type: 'permission_request', id: s('id'), tool: s('tool'), detail: s('detail'), state: state() }
    case 'ask': {
      const [command, reply] = [optStr(f.command), optStr(f.reply)]
      return { type: 'ask', item: s('item'), approval: bool(f.approval, false), text: s('text'), options: strs(f.options), command, state: state(), reply }
    }
    case 'message':
      return { type: 'message', from: s('from'), text: s('text') }
    case 'task':
      return { type: 'task', id: s('id'), title: s('title'), agent: AgentKind.from(f.agent) }
    case 'done':
      // Written before the end of a program was a line like others; some have a report in it.
      return s('summary').trim() ? { type: 'agent_text', text: s('summary') } : null
    default:
      return null
  }
}

function hunkFrom(raw: unknown): DiffHunk {
  const f = fields(raw)
  const line = (l: Fields): DiffHunk['lines'][number] => ({ kind: oneOf(l.kind, ['context', 'added', 'removed'], 'context'), text: str(l.text, '') })
  return { header: str(f.header, ''), lines: list(f.lines, (l) => line(fields(l))) }
}

function stepFrom(raw: unknown): PlanStep {
  const f = fields(raw)
  return { text: str(f.text, ''), status: oneOf(f.status, ['pending', 'in_progress', 'completed'], 'pending') }
}

/** What is saved of an item: a question leaves out what it does not have. */
export function itemJson(item: ChatItem): object {
  if (item.type !== 'ask') return item
  const { type, approval, text, options, command, state, reply } = item
  return {
    type, item: item.item, approval, text, ...(options.length > 0 && { options }), ...(command !== null && { command }), state,
    ...(reply !== null && { reply })
  }
}
