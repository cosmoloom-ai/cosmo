import type { Json } from './json'
import { planSteps, summarizeTool, toolArgs, toolDiff } from './tools'
import { toolKey } from './types'
import type { ChatOp, ContextUsage, DiffHunk, Signal } from './types'

/** Collects what the records of a transcript mean for the chat. */
export class Emit {
  private ops: ChatOp[] = []
  private signals: Signal[] = []

  /** What was collected; the next call gives only what came after. */
  takeOps(): ChatOp[] {
    return this.ops.splice(0)
  }

  takeSignals(): Signal[] {
    return this.signals.splice(0)
  }

  /** A prompt the user typed (a blank one is none); it starts a turn. */
  prompt(key: string | null, text: string): void {
    if (this.said(key, text)) this.signals.push({ kind: 'turn_started' })
  }

  /** A prompt, where something else tells when turns start. */
  said(key: string | null, text: string): boolean {
    if (!text.trim()) return false
    this.ops.push({ kind: 'user_seen', key, text: text.trim() })
    return true
  }

  reply(key: string | null, text: string): void {
    this.words('agent_text', key, text)
  }

  thought(key: string | null, text: string): void {
    this.words('thinking', key, text)
  }

  status(key: string | null, text: string): void {
    this.words('status', key, text)
  }

  failure(key: string | null, text: string): void {
    this.words('error', key, text)
  }

  private words(type: 'agent_text' | 'thinking' | 'status' | 'error', key: string | null, text: string): void {
    if (text.trim()) this.ops.push({ kind: 'upsert', key, item: { type, text: text.trim() } })
  }

  /** A tool call and the file change it makes; a todo list is the plan it is. `args` may be JSON text. */
  call(id: string, name: string, args: Json | undefined): void {
    const input = toolArgs(args)
    const steps = planSteps(name, input)
    if (steps) {
      this.ops.push({ kind: 'upsert', key: `plan:${id}`, item: { type: 'plan', steps } })
      return
    }
    this.toolCall(id, name, summarizeTool(name, input))
    const change = toolDiff(name, input)
    if (change) this.diff(`diff:${id}`, change.file, change.hunks)
  }

  diff(key: string, file: string, hunks: DiffHunk[]): void {
    this.ops.push({ kind: 'upsert', key, item: { type: 'diff', file, hunks } })
  }

  toolCall(id: string, name: string, input: string): void {
    this.ops.push({ kind: 'upsert', key: toolKey(id), item: { type: 'tool_call', id, name, input, output: null, status: 'running' } })
  }

  result(id: string, output: string, ok: boolean): void {
    this.ops.push({ kind: 'tool_result', id, output, ok })
  }

  usage(value: ContextUsage): void {
    this.ops.push({ kind: 'usage', value })
  }

  /** The agent named the conversation (`custom`: the user did, in the agent). */
  title(text: string, custom: boolean): void {
    this.ops.push({ kind: 'title', text, custom })
  }

  op(op: ChatOp): void {
    this.ops.push(op)
  }

  signal(signal: Signal): void {
    this.signals.push(signal)
  }
}
