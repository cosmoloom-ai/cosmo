import type { ChatEntry } from './types'

/** How many messages whose copy is still expected are kept. */
const MOST = 20
/** A message at least this long is known by its start: agents add to long ones, or cut them. */
const KNOWN_BY = 40

/** Text Cosmo typed that the agent's record will repeat, and the entry it is shown in. */
export interface Echo<E extends ChatEntry> {
  text: string
  entry: E | null
}

/** What was typed into an agent and has not come back in its record yet. */
export class Echoes<E extends ChatEntry> {
  private list: Echo<E>[] = []

  expect(text: string, entry: E | null): void {
    this.list.push({ text: words(text), entry })
    if (this.list.length > MOST) this.list.shift()
  }

  /** The one that `text` is a copy of. */
  find(text: string): Echo<E> | null {
    const seen = words(text)
    const isLong = (text: string): boolean => text.length >= KNOWN_BY && (seen.startsWith(text.slice(0, KNOWN_BY)) || seen.includes(text))
    return this.list.find(({ text: typed }) => typed === seen || isLong(typed)) ?? null
  }

  /** The entries of messages that no word of the agent has shown yet. */
  typed(): E[] {
    return this.list.flatMap(({ entry }) => (entry?.delivery === 'typed' ? [entry] : []))
  }

  /** It came back, or is not expected any more. */
  drop(entry: Echo<E> | E): void {
    this.list = this.list.filter((echo) => echo !== entry && echo.entry !== entry)
  }

  /** The entries before `seq` are gone. Their copies are still not to be shown: they were once. */
  forgetEntries(seq: number): void {
    for (const echo of this.list) if (echo.entry && echo.entry.seq < seq) echo.entry = null
  }

  clear(): void {
    this.list = []
  }
}

/** Text with every run of white space as one space: agents wrap what is typed. */
const words = (text: string): string => text.trim().replace(/\s+/g, ' ')
