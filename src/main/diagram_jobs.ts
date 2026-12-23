import { mergeDiagrams } from '../shared/diagram_merge'
import type { DiagramAsk, DiagramJob } from '../shared/diagrams'
import { Diagram } from '../core/diagrams/model'
import { Kind } from '../core/diagrams/kinds'
import { parseReply, prompt } from '../core/diagrams/prompt'
import { fitDiagram, fromKey, platforms } from '../core/manifest/platform'
import { newId } from '../core/model'
import { designContext } from '../core/pipeline'
import type { Store } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { createDiagram, readDiagram, saveDiagram } from './diagram_files'
import { focused } from './diagram_prompts'
import { text, why } from './text'

/** Asks an agent one thing and resolves with its answer. */
export type Ask = (root: string, prompt: string) => Promise<string>

interface Entry extends DiagramJob {
  root: string
  ask: DiagramAsk
}

/** How often a change is put on a file that keeps changing under it. */
const TRIES = 5

/** What agents draw and change in the background: one thing at a time in each workspace. */
export class DiagramJobs extends Emitter<{ change: string }> {
  private entries: Entry[] = []
  private readonly busy = new Set<string>()

  constructor(private readonly storeOf: (root: string) => Store, private readonly askAgent: Ask) {
    super()
  }

  of(root: string): DiagramJob[] {
    return this.entries.filter((entry) => entry.root === root).map(({ id, key, makes, kind, text: asked, state, error }) => ({ id, key, makes, kind, text: asked, state, error }))
  }

  async add(root: string, ask: DiagramAsk): Promise<void> {
    if (ask.do === 'draw') this.entries.push(...ask.kinds.map((kind) => this.entry(root, ask, kind, null, ask.subject)))
    else {
      const file = await readDiagram(this.storeOf(root), ask.key)
      if (!file) throw new Error(text('diagrams.gone'))
      this.entries.push(this.entry(root, ask, Diagram.kind(file.diagram), ask.key, ask.request))
    }
    this.emit('change', root)
    void this.work(root)
  }

  private entry(root: string, ask: DiagramAsk, kind: Kind, key: string | null, asked: string): Entry {
    return { id: newId('draw'), root, ask, key, makes: ask.do === 'draw', kind, text: asked, state: 'queued', error: null }
  }

  /** Takes a job off the list: one that waits is not started, the answer of one that runs is not used. */
  drop(root: string, ids: readonly string[]): void {
    this.entries = this.entries.filter((entry) => entry.root !== root || !ids.includes(entry.id))
    this.emit('change', root)
  }

  private async work(root: string): Promise<void> {
    if (this.busy.has(root)) return
    this.busy.add(root)
    for (;;) {
      const next = this.entries.find((entry) => entry.root === root && entry.state === 'queued')
      if (!next) break
      next.state = 'working'
      this.emit('change', root)
      try {
        next.key = await this.run(next)
        next.state = 'done'
      } catch (error) {
        next.state = 'failed'
        next.error = why(error)
      }
      this.emit('change', root)
    }
    this.busy.delete(root)
  }

  private wanted(entry: Entry): boolean {
    return this.entries.includes(entry)
  }

  private async run(entry: Entry): Promise<string | null> {
    const { root, ask, kind } = entry
    const store = this.storeOf(root)
    if (ask.do === 'draw') {
      const d = parseReply(await this.askAgent(root, prompt(kind, ask.subject, designContext(store), null)), kind)
      if (!this.wanted(entry)) return null
      if (!d.title.trim()) d.title = ask.subject.trim() || text(Kind.key(kind))
      fitDiagram(d, platforms(store), null)
      return createDiagram(store, `${kind} ${ask.subject}`.trim(), d)
    }
    const before = await readDiagram(store, ask.key)
    if (!before) throw new Error(text('diagrams.gone'))
    const answer = parseReply(await this.askAgent(root, prompt(kind, focused(before.diagram, ask.request, ask.focus), designContext(store), before.diagram)), kind)
    if (!this.wanted(entry)) return null
    if (!answer.title.trim()) answer.title = before.diagram.title
    fitDiagram(answer, platforms(store), fromKey(ask.key))
    // The user may have worked on it while the agent did: both changes are kept.
    for (let tries = 0; tries < TRIES; tries++) {
      const now = await readDiagram(store, ask.key)
      if (!now) throw new Error(text('diagrams.gone'))
      const saved = saveDiagram(store, ask.key, mergeDiagrams(before.diagram, now.diagram, answer), now.version)
      if ('key' in saved) return saved.key
    }
    throw new Error(text('diagrams.keeps_changing'))
  }
}
