import path from 'node:path'
import * as home from '../home'
import type { Emit } from './emit'
import { filled, items, text } from './json'
import type { Json } from './json'
import { firstThere, headRecords, namesIn, newTranscripts, touchedFolders } from './locate'
import type { Created } from './locate'
import type { ReaderContext } from './reader'
import { resultText } from './tools'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'

// Qwen Code (a fork of Gemini CLI) records a session in `~/.qwen/projects/<project>/chats/<id>.jsonl`; a record's message
// is a Gemini `Content` (`parts` with `text`, `functionCall` or `functionResponse`). Every record names the folder.

export const qwenReader = (ctx: ReaderContext): TranscriptReader => new TranscriptReader(ctx, new Chats(path.join(home.dir(), '.qwen', 'projects')))

export class Chats implements TranscriptFormat {
  constructor(private readonly projects: string) {}

  async recent(since: number): Promise<Created[]> {
    const chats = await touchedFolders(this.projects, since, 'chats')
    return (await Promise.all(chats.map((dir) => newTranscripts(dir, since)))).flat()
  }

  async byId(session: string): Promise<string | null> {
    return firstThere((await namesIn(this.projects)).map((project) => path.join(this.projects, project, 'chats', `${session}.jsonl`)))
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    const head = await headRecords(file, 5)
    const first = (field: string): string | null => head.map((r) => filled(r[field])).find((v) => v !== null) ?? null
    return { session: first('sessionId') ?? path.basename(file, '.jsonl'), folder: first('cwd') }
  }

  record(v: Json, out: Emit): void {
    const uuid = text(v.uuid)
    const key = (i: number, part: string): string | null => (uuid ? `q:${uuid}:${i}:${part}` : null)
    const parts = items(v.message?.parts)
    switch (text(v.type)) {
      case 'user':
        // One with a subtype is a slash command or what it printed.
        if (typeof v.subtype !== 'string') out.prompt(key(0, 'u'), parts.map((p) => text(p.text)).join(''))
        return
      case 'assistant':
        parts.forEach((p, i) => {
          if (p.functionCall) out.call(filled(p.functionCall.id) ?? `${uuid}-${i}`, filled(p.functionCall.name) ?? 'tool', p.functionCall.args)
          else if (p.thought) out.thought(key(i, 't'), text(p.text))
          else out.reply(key(i, 't'), text(p.text))
        })
        return
      case 'tool_result': {
        const result = v.toolCallResult
        const response = parts.find((p) => p.functionResponse)?.functionResponse
        const id = filled(result?.callId) ?? filled(response?.id)
        const shown = result?.resultDisplay
        const output = filled(shown) ?? filled(shown?.fileDiff) ?? resultText(response?.response)
        if (id !== null) out.result(id, output, !/^(?:error|cancelled)$/.test(text(result?.status)) && !result?.error)
      }
    }
  }
}
