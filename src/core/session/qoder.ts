import path from 'node:path'
import * as home from '../home'
import { record } from './claude'
import { filled, items, text } from './json'
import type { Json } from './json'
import { firstThere, headRecords, namesIn, newTranscripts, touchedFolders } from './locate'
import type { Created } from './locate'
import type { ReaderContext } from './reader'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'

// Qoder CLI writes Claude Code's transcript format to `~/.qoder/projects/<project>/<id>.jsonl`, with first records of its own.

export const qoderReader = (ctx: ReaderContext): TranscriptReader => new TranscriptReader(ctx, new Projects(path.join(home.dir(), '.qoder', 'projects')))

export class Projects implements TranscriptFormat {
  constructor(private readonly dir: string) {}

  async recent(since: number): Promise<Created[]> {
    const projects = await touchedFolders(this.dir, since)
    return (await Promise.all(projects.map((project) => newTranscripts(project, since)))).flat()
  }

  async byId(session: string): Promise<string | null> {
    return firstThere((await namesIn(this.dir)).map((project) => path.join(this.dir, project, `${session}.jsonl`)))
  }

  async about(file: string): Promise<{ session: string | null; folder: string | null }> {
    const folders = (await headRecords(file, 20)).map(folderIn)
    return { session: path.basename(file, '.jsonl'), folder: folders.find((f) => f !== null) ?? null }
  }

  record = record
}

/** The folder a first record names. */
export function folderIn(v: Json): string | null {
  return filled(v.cwd) ?? (text(v.type) === 'workspace-directories' ? filled(items(v.directories)[0]) : null)
}
