import { isDeepStrictEqual } from 'node:util'
import { Emitter } from '../util/emitter'
import { bool, fields, list, num, oneOf, optStr, str, strs } from '../util/fields'
import { itemFrom, itemJson, queueFrom, usageFrom } from './chat_saved'
import { Echoes } from './echoes'
import { clipMiddle, isOpen, oneLine, toolKey } from './types'
import type { ChatEntry, ChatItem, ChatOp, ContextUsage, Delivery, PermissionState, PlanStep } from './types'

const DELIVERIES = ['typed', 'accepted', 'unconfirmed'] as const

/** Entries a chat keeps, oldest go first. It may run a tenth over, so that it is trimmed once in a while and not on every push. */
export const MAX_ENTRIES = 5000
/** Tool output kept per call. */
export const MAX_OUTPUT = 4000

/** A message waiting for the agent. Its id stays while it waits, so a click on a row drawn earlier never acts on another message. */
export interface QueuedMessage {
  id: number
  text: string
}

/** What moved in a chat since a revision. */
export interface ChatChange {
  revision: number
  /** The list was cut or is new: `entries` is all of it. */
  reset: boolean
  /** Entries before this one are gone (a long chat is trimmed). */
  first_seq: number
  /** The entries added or changed, in order. */
  entries: ChatEntry[]
}

/** The revision a chat has when it was read from its saved form, and one before every chat. */
export const SAVED_REVISION = 1
export const NOTHING_SAVED = -1

/** An entry as it is saved. */
export type SavedEntry = Pick<ChatEntry, 'seq' | 'ts' | 'delivery'> & { key?: string | null; item: unknown }

/** What a saved copy of a chat lacks. */
export interface SavedChat extends Omit<ChatChange, 'revision' | 'entries'> {
  entries: SavedEntry[]
  /** All but the entries. */
  rest: object
}

interface Stored extends ChatEntry {
  /** The chat's revision when this entry last changed. */
  rev: number
}

export type PermissionItem = ChatItem & { type: 'permission_request' }

/** A session's conversation. Emits `change` with its new revision, once per call that changed something. */
export class Chat extends Emitter<{ change: number }> {
  private list: Stored[] = []
  private byKey = new Map<string, Stored>()
  private nextSeq = 0
  private rev = 0
  /** Entries were taken out of the list at this revision. */
  private cutAt = 0
  private readonly echoes = new Echoes<Stored>()
  /** Records deliberately not shown (the pointer to the brief), so that reading them again never shows them. */
  private skipped = new Set<string>()
  private waiting: QueuedMessage[] = []
  /** The last id given to a queued message: none is given twice. */
  private queuedSeq = 0
  /** A turn failed: queued messages wait for Resume instead of going into the same failure. */
  private paused = false
  private context: ContextUsage | null = null
  private title: { text: string; custom: boolean } | null = null

  /** A saved chat. Entries of a kind this version does not know are left out. */
  static from(raw: unknown): Chat {
    const f = fields(raw)
    const chat = new Chat()
    for (const e of list(f.entries, fields)) {
      const item = itemFrom(fields(e.item))
      if (!item) continue
      const delivery = e.delivery === undefined ? undefined : oneOf(e.delivery, DELIVERIES, 'accepted')
      const entry: Stored = { seq: num(e.seq, chat.nextSeq), ts: num(e.ts, 0), key: optStr(e.key), ...(delivery && { delivery }), item, rev: SAVED_REVISION }
      chat.add(entry)
      // The agent's record may still show it.
      if (delivery && entry.key === null) chat.echoes.expect(textOf(item), entry)
    }
    chat.nextSeq = Math.max(chat.nextSeq, num(f.next_seq, 0))
    chat.rev = SAVED_REVISION
    chat.skipped = new Set(strs(f.skipped))
    chat.waiting = queueFrom(f.queued)
    chat.queuedSeq = Math.max(num(f.queued_seq, 0), ...chat.waiting.map((q) => q.id))
    chat.paused = bool(f.queue_paused, false)
    if (f.usage) chat.context = usageFrom(fields(f.usage))
    if (Array.isArray(f.title)) chat.title = { text: str(f.title[0], ''), custom: bool(f.title[1], false) }
    return chat
  }

  toJSON(): object {
    return { entries: this.list.map(savedEntry), ...this.rest() }
  }

  /** What a copy that was saved at `revision` lacks. */
  savedSince(revision: number): SavedChat {
    const { reset, first_seq, entries } = this.changesSince(revision)
    return { reset, first_seq, entries: entries.map(savedEntry), rest: this.rest() }
  }

  private rest(): object {
    return {
      next_seq: this.nextSeq,
      skipped: [...this.skipped],
      ...(this.waiting.length > 0 && { queued: this.waiting }),
      ...(this.queuedSeq > 0 && { queued_seq: this.queuedSeq }),
      ...(this.paused && { queue_paused: true }),
      ...(this.context && { usage: this.context }),
      ...(this.title && { title: [this.title.text, this.title.custom] })
    }
  }

  // ---- reading ----

  entries(): readonly ChatEntry[] {
    return this.list
  }

  /** Moves on every change. */
  revision(): number {
    return this.rev
  }

  isEmpty(): boolean {
    return this.list.length === 0
  }

  /** What a view that shows the chat as of `revision` has to update (0: it shows nothing yet). */
  changesSince(revision: number): ChatChange {
    const reset = revision < this.cutAt || revision > this.rev
    return {
      revision: this.rev,
      reset,
      first_seq: this.list[0]?.seq ?? this.nextSeq,
      entries: reset ? [...this.list] : this.list.filter((e) => e.rev > revision)
    }
  }

  /** The agent's own name for the conversation, and whether the user set it there. */
  agentTitle(): [title: string, custom: boolean] | null {
    return this.title && [this.title.text, this.title.custom]
  }

  usage(): ContextUsage | null {
    return this.context
  }

  latestPlan(): PlanStep[] | null {
    const found = this.list.findLast((e) => e.item.type === 'plan')
    return found?.item.type === 'plan' ? found.item.steps : null
  }

  /** A tool the agent called has not finished, as its record tells. */
  runsTool(): boolean {
    return this.list.some(({ item }) => item.type === 'tool_call' && item.status === 'running')
  }

  /** Prompts the user sent, oldest first, the same one in a row once (for Up / Down recall). */
  sentPrompts(): string[] {
    const out: string[] = []
    for (const { item } of this.list) {
      if (item.type !== 'user_message') continue
      const text = item.text.trim()
      if (text && out.at(-1) !== text) out.push(text)
    }
    return out
  }

  // ---- adding ----

  /** Append an item; its `seq`. */
  push(item: ChatItem): number {
    const { seq } = this.append(null, item)
    this.changed()
    return seq
  }

  /** The turn ended in an error. The agent's record may tell it too, before or after: it is shown once. */
  failed(text: string): void {
    if (this.toldFailure(text)) return
    this.append(null, { type: 'error', text: text.trim() })
    this.changed()
  }

  /** The entry that shows this error, if it is of the last turn. */
  private toldFailure(text: string): Stored | undefined {
    const from = this.list.findLastIndex(({ item }) => item.type === 'user_message')
    return this.list.slice(from + 1).find(({ item }) => item.type === 'error' && item.text === text.trim())
  }

  /** Something Cosmo sent to the agent: shown now, and its copy in the agent's own record is not shown again. */
  userMessage(text: string): void {
    this.echoes.expect(text, this.append(null, { type: 'user_message', text: text.trim() }))
    this.changed()
  }

  /**
   * The agent's record will hold `text` as a user message that is not to be shown again. `seq`: the entry that shows it already;
   * null for a text the user did not write (the one-line pointer to the brief). `confirms`: the record or a hook always shows what the
   * agent took, so the entry says how far it came.
   */
  expectEcho(text: string, seq: number | null = null, confirms = false): void {
    const entry = seq === null ? null : this.entry(seq)
    this.echoes.expect(text, entry)
    if (!entry || !confirms) return
    this.delivered(entry, 'typed')
    this.changed()
  }

  /** The agent took `text`: one of its hooks says so, before its record does. */
  accepted(text: string): void {
    const entry = this.echoes.find(text)?.entry
    if (!entry?.delivery || entry.delivery === 'accepted') return
    this.delivered(entry, 'accepted')
    this.changed()
  }

  /** A message was typed, and nothing of the agent has shown it yet. */
  awaitsDelivery(): boolean {
    return this.echoes.typed().length > 0
  }

  /** The agent rests, or is gone, and never showed the messages that still count as typed. One that shows later is accepted after all. */
  giveUpDelivery(): void {
    const lost = this.echoes.typed()
    for (const entry of lost) this.delivered(entry, 'unconfirmed')
    if (lost.length > 0) this.changed()
  }

  /** Take a message that was not confirmed out of the chat, to send it again; its text, or null when there is no such message (any more). */
  takeUnconfirmed(seq: number): string | null {
    const entry = this.entry(seq)
    if (entry?.delivery !== 'unconfirmed') return null
    this.list.splice(this.list.indexOf(entry), 1)
    this.echoes.drop(entry)
    this.cutAt = ++this.rev
    this.changed()
    return textOf(entry.item)
  }

  /** Make a reader's changes. */
  apply(ops: readonly ChatOp[]): void {
    const before = this.rev
    for (const op of ops) this.applyOne(op)
    if (this.rev !== before) this.changed()
  }

  private applyOne(op: ChatOp): void {
    switch (op.kind) {
      case 'upsert':
        return this.upsert(op.key, op.item)
      case 'user_seen':
        return this.userSeen(op.key, op.text)
      case 'tool_result': {
        const entry = this.byKey.get(toolKey(op.id))
        if (entry?.item.type !== 'tool_call') return
        return this.replace(entry, { ...entry.item, output: clipMiddle(op.output, MAX_OUTPUT), status: op.ok ? 'ok' : 'error' })
      }
      case 'rekey': {
        const entry = this.byKey.get(op.from)
        if (!entry || this.byKey.has(op.to)) return
        this.byKey.delete(op.from)
        entry.key = op.to
        this.byKey.set(op.to, entry)
        return this.mark(entry)
      }
      case 'usage':
        if (isDeepStrictEqual(this.context, op.value)) return
        this.context = op.value
        this.rev++
        return
      case 'title': {
        const text = oneLine(op.text, 120)
        // A title the user set is not replaced by the agent's own.
        if (!text || text === this.title?.text || (this.title?.custom && !op.custom)) return
        this.title = { text, custom: op.custom }
        this.rev++
      }
    }
  }

  private upsert(key: string | null, item: ChatItem): void {
    const entry = key === null ? undefined : this.byKey.get(key)
    if (!entry) {
      const told = item.type === 'error' ? this.toldFailure(item.text) : undefined
      return void (told ? this.takeKey(told, key) : this.append(key, item))
    }
    // A prompt already shown stays as the user wrote it.
    if (entry.item.type === 'user_message') return
    // A record read again only says that the call was made: its result stays.
    const done = entry.item.type === 'tool_call' && item.type === 'tool_call' && item.status === 'running' ? entry.item : null
    this.replace(entry, done && item.type === 'tool_call' ? { ...item, output: done.output, status: done.status } : item)
  }

  private userSeen(key: string | null, text: string): void {
    if (key !== null && (this.byKey.has(key) || this.skipped.has(key))) return
    if (!text.trim()) return
    const echo = this.echoes.find(text)
    if (!echo) return void this.append(key, { type: 'user_message', text: text.trim() })
    this.echoes.drop(echo)
    if (echo.entry?.delivery) this.delivered(echo.entry, 'accepted')
    if (echo.entry) this.takeKey(echo.entry, key)
    else if (key !== null) this.skipped.add(key)
  }

  /** Shown already: the entry takes the record's key, so that reading it again adds nothing. */
  private takeKey(entry: Stored, key: string | null): void {
    if (key === null || entry.key !== null) return
    entry.key = key
    this.byKey.set(key, entry)
    this.mark(entry)
  }

  // ---- queued messages ----

  /** Messages waiting for the agent, in order. */
  queued(): readonly QueuedMessage[] {
    return this.waiting
  }

  /** Hold a message until the agent can take it; its id. */
  queue(text: string): number {
    const id = ++this.queuedSeq
    this.setQueue([...this.waiting, { id, text: text.trim() }])
    return id
  }

  /** Take the texts of the first `count` waiting messages, to send them now. */
  takeQueued(count = this.waiting.length): string[] {
    const texts = this.waiting.slice(0, count).map((q) => q.text)
    if (texts.length > 0) this.setQueue(this.waiting.slice(count))
    return texts
  }

  /** Change a waiting message (an empty text deletes it). False when it waits no more. */
  editQueued(id: number, text: string): boolean {
    const ix = this.placeOf(id)
    if (ix < 0) return false
    this.setQueue(text.trim() ? this.waiting.with(ix, { id, text: text.trim() }) : this.waiting.toSpliced(ix, 1))
    return true
  }

  /** Take a waiting message out, with the place it had; null when it waits no more. */
  removeQueued(id: number): [place: number, message: QueuedMessage] | null {
    const ix = this.placeOf(id)
    if (ix < 0) return null
    const message = this.waiting[ix]!
    this.setQueue(this.waiting.toSpliced(ix, 1))
    return [ix, message]
  }

  /** Put back a message `removeQueued` gave. */
  restoreQueued(ix: number, message: QueuedMessage): void {
    this.setQueue(this.waiting.toSpliced(ix, 0, message))
  }

  /** Move a waiting message `by` places (negative: sooner). False when it waits no more or cannot move. */
  moveQueued(id: number, by: number): boolean {
    const from = this.placeOf(id)
    const to = Math.max(0, Math.min(this.waiting.length - 1, from + by))
    if (from < 0 || to === from) return false
    this.setQueue(this.waiting.toSpliced(from, 1).toSpliced(to, 0, this.waiting[from]!))
    return true
  }

  /** Join the messages that wait next to each other into one with a new id; one that has to go `alone` stays as it is. False: nothing to join. */
  mergeQueued(alone: (text: string) => boolean): boolean {
    const merged: QueuedMessage[] = []
    let open = false
    for (const message of this.waiting) {
      const joins = !alone(message.text)
      const last = merged.at(-1)
      if (joins && open && last) merged[merged.length - 1] = { id: ++this.queuedSeq, text: `${last.text}\n\n${message.text}` }
      else merged.push(message)
      open = joins
    }
    if (merged.length === this.waiting.length) return false
    this.setQueue(merged)
    return true
  }

  /** Whether queued messages wait for Resume. */
  queuePaused(): boolean {
    return this.paused && this.waiting.length > 0
  }

  /** The last turn failed or was interrupted, and nothing was said since. */
  cutShort(): boolean {
    return this.paused
  }

  setQueuePaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.rev++
    this.changed()
  }

  private placeOf(id: number): number {
    return this.waiting.findIndex((q) => q.id === id)
  }

  private setQueue(queue: QueuedMessage[]): void {
    this.waiting = queue
    this.rev++
    this.changed()
  }

  // ---- cards that wait for the user ----

  /** Permission requests that are not settled yet, answered ones the agent has not taken among them. */
  openPermissions(): PermissionItem[] {
    return this.list.flatMap(({ item }) => (item.type === 'permission_request' && isOpen(item.state) ? [item] : []))
  }

  hasPendingPermission(): boolean {
    return this.list.some(({ item }) => item.type === 'permission_request' && item.state === 'pending')
  }

  /** Move a permission card on. False when it is settled already. */
  setPermission(request: string, state: PermissionState): boolean {
    const entry = this.list.findLast(({ item }) => item.type === 'permission_request' && item.id === request)
    if (entry?.item.type !== 'permission_request' || !isOpen(entry.item.state)) return false
    this.replace(entry, { ...entry.item, state })
    this.changed()
    return true
  }

  /** Inbox items of questions still waiting for the user. */
  pendingAsks(): string[] {
    return this.list.flatMap(({ item }) => (item.type === 'ask' && item.state === 'pending' ? [item.item] : []))
  }

  /** Settle a question (answered here or in the Inbox, or expired). False when it was not pending. */
  setAsk(inboxItem: string, state: PermissionState, answer: string | null): boolean {
    const entry = this.list.findLast(({ item }) => item.type === 'ask' && item.item === inboxItem)
    if (entry?.item.type !== 'ask' || entry.item.state !== 'pending') return false
    this.replace(entry, { ...entry.item, state, reply: answer?.trim() || null })
    this.changed()
    return true
  }

  /** Settle every waiting card (the run ended, the agent moved on); the ids of the permission requests among them. */
  settleAll(state: PermissionState): string[] {
    const requests: string[] = []
    this.replaceEach((item) => {
      if ((item.type !== 'permission_request' && item.type !== 'ask') || !isOpen(item.state)) return null
      if (item.type === 'permission_request') requests.push(item.id)
      return { ...item, state }
    })
    return requests
  }

  /** Tool calls still running have finished (the turn or the run ended). */
  finishRunningTools(): void {
    this.replaceEach((item) => (item.type === 'tool_call' && item.status === 'running' ? { ...item, status: 'ok' } : null))
  }

  // ---- fork and rewind ----

  /** Keep only the entries before place `ix`; later ones, queued messages and expected echoes go. */
  truncate(ix: number): void {
    if (ix >= this.list.length) return
    for (const e of this.list.splice(ix)) this.forgetKey(e)
    this.waiting = []
    this.paused = false
    this.echoes.clear()
    this.cutAt = ++this.rev
    this.changed()
  }

  /**
   * The conversation before place `ix` as a new chat (Cosmo's notes and the run's end stay behind). `rekey` gives the
   * keys of the copied records; an entry whose key it does not know has none.
   */
  forked(ix: number, rekey: (key: string) => string | null): Chat {
    const chat = new Chat()
    for (const { key, item } of this.list.slice(0, ix)) {
      if (item.type === 'status' || item.type === 'error') continue
      chat.append(key === null ? null : rekey(key), item)
    }
    chat.title = this.title
    chat.context = this.context
    return chat
  }

  /** The records were copied under new ids: change the keys to match. */
  rekey(rekey: (key: string) => string | null): void {
    this.byKey.clear()
    this.skipped.clear()
    for (const e of this.list) {
      e.key = e.key === null ? null : rekey(e.key)
      if (e.key !== null) this.byKey.set(e.key, e)
    }
    this.cutAt = ++this.rev
    this.changed()
  }

  // ---- inside ----

  private append(key: string | null, item: ChatItem): Stored {
    const entry: Stored = { seq: this.nextSeq, ts: Date.now(), key, item, rev: ++this.rev }
    this.add(entry)
    if (this.list.length > MAX_ENTRIES * 1.1) this.trim()
    return entry
  }

  private add(entry: Stored): void {
    this.list.push(entry)
    this.nextSeq = Math.max(this.nextSeq, entry.seq + 1)
    if (entry.key !== null) this.byKey.set(entry.key, entry)
  }

  private trim(): void {
    for (const e of this.list.splice(0, this.list.length - MAX_ENTRIES)) this.forgetKey(e)
    this.echoes.forgetEntries(this.list[0]!.seq)
  }

  private forgetKey(entry: Stored): void {
    if (entry.key !== null && this.byKey.get(entry.key) === entry) this.byKey.delete(entry.key)
  }

  private replace(entry: Stored, item: ChatItem): void {
    if (isDeepStrictEqual(entry.item, item)) return
    entry.item = item
    this.mark(entry)
  }

  private replaceEach(next: (item: ChatItem) => ChatItem | null): void {
    const before = this.rev
    for (const entry of this.list) {
      const item = next(entry.item)
      if (item) this.replace(entry, item)
    }
    if (this.rev !== before) this.changed()
  }

  private mark(entry: Stored): void {
    entry.rev = ++this.rev
  }

  private changed(): void {
    this.emit('change', this.rev)
  }

  private entry(seq: number): Stored | null {
    return this.list.findLast((e) => e.seq === seq) ?? null
  }

  private delivered(entry: Stored, delivery: Delivery): void {
    entry.delivery = delivery
    this.mark(entry)
  }
}

const savedEntry = ({ seq, ts, key, delivery, item }: ChatEntry): SavedEntry => (
  { seq, ts, ...(key !== null && { key }), ...(delivery && { delivery }), item: itemJson(item) }
)

/** What a message says; nothing for another item. */
const textOf = (item: ChatItem): string => (item.type === 'user_message' || item.type === 'message' ? item.text : '')
