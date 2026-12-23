import path from 'node:path'
import { tf } from '../i18n'
import { LineReader } from '../util/line_reader'
import { number, text } from './json'
import type { Json } from './json'
import { Reader } from './reader'
import type { ReaderContext } from './reader'

/** The reader of a session of Cosmo's own agent for local models (`ollama_agent.ts`); null without a run. */
export function ollamaReader(ctx: ReaderContext): OllamaReader | null {
  if (!ctx.hooks?.endsWith('.hooks.jsonl')) return null
  const file = ctx.hooks.replace(/\.hooks\.jsonl$/, '.ollama.jsonl')
  return new OllamaReader(file, ctx.source === file ? ctx.offset : 0)
}

/** Follows the journal of a session. */
export class OllamaReader extends Reader {
  private readonly lines: LineReader
  /** The answer being written, and where in the journal it starts. */
  private growing: { id: string; text: string; thinking: string; from: number } | null = null

  constructor(file: string, offset = 0) {
    super()
    this.lines = new LineReader(file, offset)
  }

  /** The start of an unfinished answer: after a restart it is read again from there, whole. */
  position(): [file: string | null, offset: number] {
    return [path.normalize(this.lines.file), this.growing?.from ?? this.lines.offset]
  }

  protected async look(): Promise<void> {
    this.watch(this.lines.file)
    await this.readNew(this.lines, (event, offset) => this.event(event, offset))
  }

  private event(e: Json, offset: number): void {
    const { out } = this
    const [kind, id, said, name] = [text(e.event), text(e.id), text(e.text), text(e.name)]
    const key = id ? `ollama:${id}` : `ollama:@${offset}`
    if (kind !== 'delta' && kind !== 'thinking_delta' && kind !== 'thinking') this.growing = null
    switch (kind) {
      case 'ready':
        out.signal({ kind: 'session_id', value: id })
        out.signal({ kind: 'source_path', value: this.lines.file })
        return out.signal({ kind: 'ready' })
      case 'user':
        return out.prompt(key, said)
      case 'delta':
      case 'thinking_delta': {
        if (this.growing?.id !== id) this.growing = { id, text: '', thinking: '', from: offset }
        if (kind === 'delta') return out.reply(key, (this.growing.text += said))
        return out.thought(`ollama:think:${id}`, (this.growing.thinking += said))
      }
      case 'thinking':
        return out.thought(`ollama:think:${id}`, said)
      case 'reply':
        return out.reply(key, said)
      case 'trimmed':
        return out.status(key, tf('chat.ollama_trimmed', { n: number(e.count) }))
      case 'call':
        return out.call(id, name, e.args)
      case 'approval':
        return out.signal({ kind: 'permission_asked', request: id, tool: name, detail: text(e.detail), held: true })
      case 'approval_taken':
        return out.signal({ kind: 'permission_taken', request: id })
      case 'result':
        return out.result(id, said, Boolean(e.ok))
      case 'done':
        return out.signal({ kind: 'turn_ended' })
      case 'error':
        return out.signal({ kind: 'turn_failed', value: said })
    }
  }
}
