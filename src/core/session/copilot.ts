import path from 'node:path'
import type { Emit } from './emit'
import { filled, firstText, items, text } from './json'
import type { Json } from './json'
import { agentHome, createdSince, firstThere, headRecords, touchedFolders } from './locate'
import type { Created } from './locate'
import type { ReaderContext } from './reader'
import { resultText } from './tools'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'

// GitHub Copilot CLI keeps a session in `$COPILOT_HOME/session-state/<id>/`; its `events.jsonl` has one event per line.

export const copilotReader = (ctx: ReaderContext): TranscriptReader =>
  new TranscriptReader(ctx, new Sessions(path.join(agentHome(ctx.home, 'COPILOT_HOME', '.copilot'), 'session-state')))

const EVENTS = 'events.jsonl'

export class Sessions implements TranscriptFormat {
  constructor(private readonly dir: string) {}

  async recent(since: number): Promise<Created[]> {
    const sessions = await touchedFolders(this.dir, since)
    return (await Promise.all(sessions.map((session) => createdSince(path.join(session, EVENTS), since)))).flat()
  }

  byId(session: string): Promise<string | null> {
    return firstThere([path.join(this.dir, session, EVENTS)])
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    const start = (await headRecords(file, 20)).find((e) => text(e.type) === 'session.start')
    return { session: path.basename(path.dirname(file)), folder: firstText(start?.data?.context, ['cwd', 'gitRoot']) }
  }

  record(event: Json, out: Emit): void {
    const d = event.data
    // What a subagent does by itself is not chat.
    if (!d || filled(event.agentId) || filled(d.parentToolCallId)) return
    const id = text(event.id)
    const key = (part: string): string | null => (id ? `cp:${id}:${part}` : null)
    switch (text(event.type)) {
      case 'user.message':
        // `agent-…`: a prompt the agent wrote itself.
        if (!text(d.source).startsWith('agent-')) out.prompt(key('u'), text(d.content))
        return
      case 'assistant.message':
        out.thought(key('th'), text(d.reasoningText))
        out.reply(key('t'), text(d.content))
        for (const request of items(d.toolRequests)) {
          const name = filled(request.name) ?? 'tool'
          out.call(filled(request.toolCallId) ?? `${id}-${name}`, name, request.arguments)
        }
        return
      case 'tool.execution_complete': {
        const call = filled(d.toolCallId)
        const output = resultText(d.result?.content) || text(d.error?.message) || resultText(d.result)
        if (call !== null) out.result(call, output, (d.success as unknown) !== false)
        return
      }
      case 'session.error':
        return out.failure(key('e'), text(d.message))
    }
  }
}
