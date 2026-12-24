import path from 'node:path'
import { limiter, type Limiter } from '../util/async'
import { lookUp, packet, type PacketRequest } from './answers'
import { nameOf } from '../checks/outcome'
import { CodeIndex } from './code'
import type { CodeLinks } from './code/links'
import { type CheckRun, Memory, type NewNote } from './memory'

/** Where the work goes on, and where what is known about it lies. */
export interface Place {
  /** The folder: the project itself or one of its worktrees. */
  root: string
  /** The folder of its index, and the one of the memory that all worktrees of the project share. */
  index: string
  memory: string
}

/** A check that was run in the folder of a place. */
export type Ran = Omit<CheckRun, 'folder'>

/** What the knowledge of a project answers. Runs where it holds nobody up: see `worker.ts`. */
export interface Requests {
  packet(place: Place, request: PacketRequest): Promise<string | null>
  lookUp(place: Place, query: string): Promise<string>
  remember(place: Place, note: NewNote): Promise<number>
  /** Keep what came of checks, in the order they were run; `work`: what the session that ran them did meanwhile. */
  checked(place: Place, runs: Ran[], work: Pick<NewNote, 'files' | 'commit' | 'branch' | 'session'>): Promise<void>
  /** The checks of the whole project that were run in it, the last one first. */
  checks(place: Place): Promise<CheckRun[]>
  /** What the code says about the boxes of a diagram, each with the code it names. */
  links(place: Place, boxes: string[][]): Promise<CodeLinks>
  /** How many decisions there are to find. */
  decisions(place: Place): Promise<number>
}

/** Of one check, and characters of each. */
const MOST_SOLVED = 3
const SOLVED_CHARS = 600

/** Files are looked at again when the last look is older than this. */
const FRESH_MS = 1000

interface Open {
  index: CodeIndex
  oneAtATime: Limiter
  looked: number
}

export class Service implements Requests {
  private readonly indexes = new Map<string, Open>()
  private readonly memories = new Map<string, Memory>()

  packet = async (place: Place, request: PacketRequest): Promise<string | null> => packet(await this.index(place), this.memory(place), request)
  lookUp = async (place: Place, query: string): Promise<string> => lookUp(await this.index(place), this.memory(place), query)
  decisions = async (place: Place): Promise<number> => this.memory(place).latest('decision', 100).length

  async remember(place: Place, note: NewNote): Promise<number> {
    const index = await this.index(place)
    return this.memory(place).add(note, index.hashes(note.files))
  }

  links = async (place: Place, boxes: string[][]): Promise<CodeLinks> => (await this.index(place)).links(boxes)

  checks = async (place: Place): Promise<CheckRun[]> => this.memory(place).checks(place.root, 10)

  async checked(place: Place, runs: Ran[], work: Pick<NewNote, 'files' | 'commit' | 'branch' | 'session'>): Promise<void> {
    const memory = this.memory(place)
    /** What went wrong in each check, by its name, and how often. */
    const failing = new Map<string, Map<string, { times: number; text: string }>>()
    for (const run of runs) {
      const before = memory.checked({ ...run, folder: place.root })
      const known = failing.get(run.command) ?? new Map<string, { times: number; text: string }>()
      failing.set(run.command, known)
      // It went wrong when the work began already.
      if (known.size === 0 && before && !before.ok && before.failures) known.set(nameOf(before.failures), { times: 2, text: before.failures })
      if (!run.ok) {
        const name = nameOf(run.failures)
        if (name) known.set(name, { times: (known.get(name)?.times ?? 0) + 1, text: run.failures })
        continue
      }
      // What went away at the first try teaches nobody anything.
      const lasting = [...known].filter(([, { times }]) => times > 1).slice(0, MOST_SOLVED)
      failing.delete(run.command)
      if (lasting.length === 0 || work.files.length === 0) continue
      const index = await this.index(place)
      for (const [title, { text }] of lasting) memory.add({ ...work, kind: 'solved', title, text: text.slice(0, SOLVED_CHARS) }, index.hashes(work.files))
    }
  }

  close(): void {
    for (const { index } of this.indexes.values()) index.close()
    for (const memory of this.memories.values()) memory.close()
    this.indexes.clear()
    this.memories.clear()
  }

  /** The index of a folder as its files are now. */
  private async index({ root, index: dir }: Place): Promise<CodeIndex> {
    let open = this.indexes.get(root)
    if (!open) this.indexes.set(root, (open = { index: new CodeIndex(root, path.join(dir, 'index.db')), oneAtATime: limiter(1), looked: -Infinity }))
    const { index, oneAtATime } = open
    await oneAtATime(async () => {
      if (performance.now() - open.looked < FRESH_MS) return
      await index.refresh()
      open.looked = performance.now()
    })
    return index
  }

  private memory({ memory: dir }: Place): Memory {
    let memory = this.memories.get(dir)
    if (!memory) this.memories.set(dir, (memory = new Memory(path.join(dir, 'memory.db'))))
    return memory
  }
}
