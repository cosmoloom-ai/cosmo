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

// Factory Droid writes `~/.factory/sessions/<folder>/<id>.jsonl` (older builds `~/.factory/projects/…`): a `session_start`
// record with the folder, then `message` records with content blocks.

export const droidReader = (ctx: ReaderContext): TranscriptReader => new TranscriptReader(ctx, new SessionFiles(path.join(home.dir(), '.factory')))

export class SessionFiles implements TranscriptFormat {
  private readonly roots: string[]

  constructor(home: string) {
    this.roots = [path.join(home, 'sessions'), path.join(home, 'projects')]
  }

  async recent(since: number): Promise<Created[]> {
    const nested = await Promise.all(this.roots.map((root) => touchedFolders(root, since)))
    return (await Promise.all([...this.roots, ...nested.flat()].map((dir) => newTranscripts(dir, since)))).flat()
  }

  async byId(session: string): Promise<string | null> {
    const nested = await Promise.all(this.roots.map(async (root) => (await namesIn(root)).map((name) => path.join(root, name))))
    return firstThere([...this.roots, ...nested.flat()].map((dir) => path.join(dir, `${session}.jsonl`)))
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    const start = (await headRecords(file, 5)).find((r) => text(r.type) === 'session_start')
    return { session: filled(start?.id) ?? path.basename(file, '.jsonl'), folder: filled(start?.cwd) }
  }

  record(v: Json, out: Emit): void {
    const m = v.message
    // Notices for the user alone and context for the model alone are not chat.
    if (text(v.type) !== 'message' || !m || /^(?:user|llm)_only$/.test(text(m.visibility))) return
    const id = text(v.id)
    const key = (i: number, part: string): string | null => (id ? `d:${id}:${i}:${part}` : null)
    const user = text(m.role) === 'user'
    if (typeof m.content === 'string') return user ? out.prompt(key(0, 'u'), m.content) : out.reply(key(0, 't'), m.content)
    items(m.content).forEach((block, i) => {
      switch (text(block.type)) {
        case 'text':
          return user ? out.prompt(key(i, 'u'), text(block.text)) : out.reply(key(i, 't'), text(block.text))
        case 'thinking':
          return out.thought(key(i, 'th'), text(block.thinking))
        case 'tool_use':
          return out.call(filled(block.id) ?? `${id}-${i}`, filled(block.name) ?? 'tool', block.input)
        case 'tool_result':
          return out.result(text(block.tool_use_id), resultText(block.content).trimEnd(), !block.is_error)
      }
    })
  }
}
