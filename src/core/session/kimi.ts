import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Emit } from './emit'
import { filled, items, parse, text } from './json'
import type { Json } from './json'
import { FolderIndex, agentHome, createdSince, firstThere, namesIn, touchedFolders } from './locate'
import type { Created } from './locate'
import type { ReaderContext } from './reader'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'

// Kimi Code keeps a session in `$KIMI_CODE_HOME/sessions/<workspace>/<id>/`, each agent's log in `agents/<agent>/wire.jsonl`.
// Which folder a session works in is in the home's `session_index.jsonl`. Prompts, text, reasoning and turn ends are read;
// tool records are not (they show in the terminal).

export const kimiReader = (ctx: ReaderContext): TranscriptReader => new TranscriptReader(ctx, new WireLogs(agentHome(ctx.home, 'KIMI_CODE_HOME', '.kimi-code')))

export class WireLogs implements TranscriptFormat {
  private readonly sessions: string
  private readonly index: FolderIndex

  constructor(home: string) {
    this.sessions = path.join(home, 'sessions')
    this.index = new FolderIndex(path.join(home, 'session_index.jsonl'), 'sessionId', 'workDir')
  }

  async recent(since: number): Promise<Created[]> {
    const workspaces = await touchedFolders(this.sessions, since)
    const sessions = (await Promise.all(workspaces.map((dir) => touchedFolders(dir, since)))).flat()
    return (await Promise.all(sessions.map(async (session) => createdSince(await wireLog(session), since)))).flat()
  }

  async byId(session: string): Promise<string | null> {
    const folders = (await namesIn(this.sessions)).map((workspace) => path.join(this.sessions, workspace, session))
    return firstThere(await Promise.all(folders.map(wireLog)))
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    // <session>/agents/<agent>/wire.jsonl
    const session = path.basename(path.resolve(file, '../../..'))
    return { session, folder: await this.index.folderOf(session) }
  }

  record(v: Json, out: Emit): void {
    switch (text(v.type)) {
      case 'context.append_message': {
        const m = v.message
        // Reminders Kimi adds have another origin.
        if (text(m?.role) === 'user' && text(m?.origin?.kind) === 'user') out.prompt(keyOf(m?.id), typedText(m?.content))
        return
      }
      case 'context.append_loop_event': {
        const { event } = v
        if (text(event?.type) !== 'content.part') return
        out.reply(keyOf(event?.uuid), text(event?.part?.text))
        out.thought(keyOf(event?.uuid), text(event?.part?.think))
        return
      }
      case 'turn.ended':
        out.signal({ kind: 'turn_ended' })
    }
  }
}

const keyOf = (id: Json | undefined): string | null => (filled(id) === null ? null : `k:${text(id)}`)

/** The log of the main agent: the one `state.json` names, else `main`. */
export async function wireLog(session: string): Promise<string> {
  const state = parse(await fsp.readFile(path.join(session, 'state.json'), 'utf8').catch(() => ''))
  const main = Object.entries(state?.agents ?? {}).find(([, agent]) => text(agent?.type) === 'main' && !agent?.parentAgentId)
  return path.join(session, 'agents', main?.[0] ?? 'main', 'wire.jsonl')
}

/** A message's text; an image in it is `[image]`. */
export function typedText(content: Json | undefined): string {
  if (typeof content === 'string') return content
  const pieces = items(content).map((part) => (text(part.type) === 'image_url' ? '[image]' : text(part.text)))
  return pieces.filter(Boolean).join('\n')
}
