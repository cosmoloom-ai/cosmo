import path from 'node:path'
import { configDir } from '../config/dir'
import { logWarn } from '../store/log'
import { limiter, sleep } from '../util/async'
import { reason } from '../util/paths'
import { isDamage, removeDatabase } from '../util/sqlite'
import { ChatIndex } from './index'
import type { Found, Places, Question } from './types'

/** Files are looked at again when the last look is older than this: somebody who types asks with every letter. */
const FRESH_MS = 1000

export const indexFile = (): string => path.join(configDir(), 'chats', 'index.db')

export interface Requests {
  /** Reads what is new, so that the first question need not wait for it. */
  refresh(places: Places): Promise<void>
  /** Answers after `patience` milliseconds at the latest, with what is known then; null: when everything is read. */
  search(places: Places, question: Question, patience: number | null): Promise<Found>
}

export class Service implements Requests {
  private open: ChatIndex | null = null
  private readonly oneAtATime = limiter(1)
  /** The places looked at last, and when. */
  private last = { places: '', at: -Infinity }

  constructor(private readonly file = indexFile()) {}

  refresh(places: Places): Promise<void> {
    return this.oneAtATime(async () => {
      const key = JSON.stringify(places)
      if (this.last.places === key && performance.now() - this.last.at < FRESH_MS) return
      await this.withIndex((index) => index.refresh(places))
      this.last = { places: key, at: performance.now() }
    })
  }

  async search(places: Places, question: Question, patience: number | null): Promise<Found> {
    const reading = this.refresh(places)
    if (patience === null) await reading
    else await Promise.race([reading, sleep(patience)])
    return this.withIndex(async (index) => ({ hits: index.search(places.projects, question), left: index.left }))
  }

  close(): void {
    this.open?.close()
    this.open = null
  }

  /** A damaged index is made anew. */
  private async withIndex<T>(work: (index: ChatIndex) => Promise<T>): Promise<T> {
    try {
      return await work(this.index())
    } catch (e) {
      if (!isDamage(e)) throw e
      logWarn(`${this.file} is damaged (${reason(e)}) and is made anew`)
      this.close()
      removeDatabase(this.file)
      this.last.at = -Infinity
      return work(this.index())
    }
  }

  private index(): ChatIndex {
    return (this.open ??= new ChatIndex(this.file))
  }
}
