import { onTestFinished } from 'vitest'
import './session'
import { Chat } from '../../../src/core/session/chat'
import { Emit } from '../../../src/core/session/emit'
import { parse } from '../../../src/core/session/json'
import type { Json } from '../../../src/core/session/json'
import type { ReaderContext, SourceReader } from '../../../src/core/session/reader'
import type { ChatItem, ChatOp, Signal } from '../../../src/core/session/types'

/** A run that started a few seconds ago in `cwd`. */
export const context = (cwd: string, more: Partial<ReaderContext> = {}): ReaderContext => ({
  cwd, started: Math.floor(Date.now() / 1000) - 5, session: null, source: null, offset: 0, hooks: null, claimed: new Set(), home: null, ...more
})

export const items = (chat: Chat): ChatItem[] => chat.entries().map((e) => e.item)

/** What `record` makes of `lines`. */
export function replay(record: (v: Json, out: Emit) => void, lines: readonly string[], chat = new Chat()): { chat: Chat; ops: ChatOp[]; signals: Signal[] } {
  const out = new Emit()
  for (const line of lines) {
    const v = parse(line)
    if (v) record(v, out)
  }
  const ops = out.takeOps()
  chat.apply(ops)
  return { chat, ops, signals: out.takeSignals() }
}

/** Wait for something to become true (never for a time). */
export async function until(what: () => boolean): Promise<void> {
  for (const end = Date.now() + 15_000; !what(); ) {
    if (Date.now() > end) throw new Error(`never came true: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export interface Followed {
  chat: Chat
  signals: Signal[]
  /** How often something was delivered. */
  deliveries: number
}

/** Start a reader and keep what it delivers; it stops with the test. */
export function follow(reader: SourceReader, chat = new Chat()): Followed {
  const got: Followed = { chat, signals: [], deliveries: 0 }
  reader.start((ops, signals) => {
    got.deliveries++
    chat.apply(ops)
    got.signals.push(...signals)
  })
  onTestFinished(() => reader.stop())
  return got
}

/** All there is to read now. */
export async function readAll(reader: SourceReader, chat = new Chat()): Promise<Followed> {
  const got = follow(reader, chat)
  await reader.finish()
  return got
}
