import path from 'node:path'
import { isTrusted, onChange as onTrustChange } from '../core/config/workspace_trust'
import { applyAnswer, choicesOf, choose, type Change, CodeSeen, isCode, type Outcome, type Part, PARTS, requestFor } from '../core/design_updates'
import { RunState } from '../core/orchestrator'
import * as remote from '../core/remote'
import { logWarn } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { inside, reason } from '../core/util/paths'
import type { Workspace } from '../core/workspace'
import type { UpdateChoices } from '../shared/design_updates'
import { draft } from './git/drafts'
import type { Messages } from './messages'
import type { Sessions } from './sessions'
import type { Settings } from './settings'
import { text, why } from './text'
import type { Resident } from './workspaces'

/** How long the code has to be left alone first: agents and people save file after file. */
const QUIET_MS = Number(process.env.COSMO_TEST && process.env.COSMO_UPDATE_QUIET_MS) || 30_000
/** Between two requests about one project; what changes meanwhile goes into the next one. */
const APART_MS = 3 * 60_000

interface Entry {
  ws: Workspace
  seen: CodeSeen
  timer: NodeJS.Timeout | null
  /** The code changed, and nobody has looked at it yet. */
  due: boolean
  /** Ends the look that is going on. */
  working: AbortController | null
  asked: number
  /** An agent is at it, and not only Cosmo. */
  asking: boolean
  /** The failure the user was told of last: the same one is not told again. */
  told: string | null
}

/**
 * Brings diagrams, screens and contracts up to date when the code of a project changed, for whoever turned that on. It waits until nobody is in the
 * middle of something, sorts out by rules what no document is about, and asks an agent about the rest: once, with the changes, and without a
 * session. The agent only reads; what it answers Cosmo writes itself, and only into documents.
 */
export class DesignUpdates extends Emitter<{ change: { root: string } }> implements Resident {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly settings: Settings, private readonly sessions: Sessions, private readonly messages: Messages, private readonly times = { quiet: QUIET_MS, apart: APART_MS }) {
    super()
    // The last turn in the folder may be over.
    sessions.on('run', ({ root }) => {
      const entry = this.entries.get(root)
      if (entry?.due && !entry.timer) this.later(root)
    })
    onTrustChange(() => {
      for (const root of this.entries.keys()) {
        this.emit('change', { root })
        this.later(root)
      }
    })
  }

  async open(ws: Workspace): Promise<void> {
    const { root } = ws
    this.entries.set(root, { ws, seen: new CodeSeen(root, ws.store), timer: null, due: false, working: null, asked: 0, asking: false, told: null })
    ws.events.on('change', ({ domain, ids }) => domain === 'git' && (ids.length === 0 || ids.some(isCode)) && this.later(root))
  }

  /** The code may have changed while Cosmo was closed. */
  ready(root: string): void {
    this.later(root)
  }

  async close(root: string): Promise<void> {
    const entry = this.entries.get(root)
    if (!entry) return
    this.entries.delete(root)
    if (entry.timer) clearTimeout(entry.timer)
    entry.working?.abort()
  }

  choices(root: string): UpdateChoices {
    return { ...choicesOf(root), can: this.can(root) }
  }

  /** From now on: what the code is at this moment counts as what the documents say. */
  async choose(root: string, part: Part, on: boolean): Promise<void> {
    const entry = this.entries.get(root)
    if (!entry) throw new Error(`${root} is not open`)
    if (on && !this.can(root)) throw new Error(text('pset.updates_cannot'))
    choose(root, part, on)
    this.emit('change', { root })
    if (!on) {
      if (this.parts(root).length === 0) entry.working?.abort()
      await entry.seen.forget(part)
    } else await entry.seen.see([part], await entry.seen.now())
  }

  isRunning(root: string): boolean {
    return this.entries.get(root)?.asking ?? false
  }

  private can = (root: string): boolean => remote.placeOf(root) === null && isTrusted(root)

  private parts(root: string): Part[] {
    const choices = choicesOf(root)
    return PARTS.filter((part) => choices[part])
  }

  private later(root: string, wait = this.times.quiet): void {
    const entry = this.entries.get(root)
    if (!entry) return
    entry.due = true
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      entry.timer = null
      void this.look(root, entry)
    }, wait)
  }

  /** An agent is in the middle of a turn in the project's own folder. Work in a worktree counts once it is brought into that. */
  private isBusy(root: string, { ws }: Entry): boolean {
    return this.sessions.of(root).runs().some(({ state, cwd }) => RunState.isBusy(state) && inside(cwd || root, root) && !inside(cwd || root, ws.store.worktreesDir()))
  }

  private async look(root: string, entry: Entry): Promise<void> {
    const parts = this.parts(root)
    if (parts.length === 0 || !this.can(root)) return void (entry.due = false)
    // Whoever is at it now looks again when it is done; a turn that ends asks for a look.
    if (entry.working || this.isBusy(root, entry)) return
    entry.due = false
    const { signal } = (entry.working = new AbortController())
    try {
      await this.update(root, entry, parts, signal)
      if (!signal.aborted) entry.told = null
    } catch (e) {
      if (!signal.aborted) this.fail(root, entry, why(e))
      logWarn(`updating the documents of ${root}: ${reason(e)}`)
    } finally {
      entry.working = null
      if (entry.due && !entry.timer) this.later(root)
    }
  }

  private async update(root: string, entry: Entry, parts: readonly Part[], signal: AbortSignal): Promise<void> {
    const { seen, ws } = entry
    const tree = await seen.now()
    // Those that were turned on at different times have different changes before them.
    const by = new Map<string, { parts: Part[]; changes: Change[] }>()
    for (const part of parts) {
      const since = await seen.since(part, tree)
      if (!since) await seen.see([part], tree)
      else if (since.from !== tree) by.set(since.from, { parts: [...(by.get(since.from)?.parts ?? []), part], changes: since.changes })
    }
    for (const { parts, changes } of by.values()) {
      const request = await requestFor(ws.store, root, parts, changes)
      if (signal.aborted) return
      let failed: Part[] = []
      if (request) {
        const wait = entry.asked + this.times.apart - Date.now()
        if (wait > 0) return this.later(root, wait)
        entry.asked = Date.now()
        this.ask(root, entry, true)
        try {
          const answer = await draft(this.settings, root, root, 'updateDesigns', request.prompt, [], { small: true, reads: true, signal })
          if (signal.aborted) return
          const outcome = await applyAnswer(ws.store, root, request.docs, answer)
          failed = outcome.failed.map(({ doc }) => doc.part)
          this.tell(root, entry, outcome)
        } finally {
          this.ask(root, entry, false)
        }
      }
      // Also when nothing had to change: it was looked at. What was turned off meanwhile stays off, and what did not go is looked at again with the
      // next change.
      const still = this.parts(root)
      await seen.see(parts.filter((part) => still.includes(part) && !failed.includes(part)), tree)
    }
  }

  private ask(root: string, entry: Entry, asking: boolean): void {
    entry.asking = asking
    this.emit('change', { root })
  }

  /** Leads to the first of them. */
  private tell(root: string, { ws }: Entry, { changed, failed }: Outcome): void {
    const place = ({ part, rel }: Outcome['changed'][number]) => ({ root, page: { place: 'design', view: part, item: part === 'screens' ? path.basename(rel, '.html') : rel } as const })
    const named = (docs: Outcome['changed']): string => docs.map(({ title }) => title).join(', ')
    if (changed.length > 0) {
      if (changed.some(({ part }) => part === 'screens')) ws.events.bump('design', ['.cosmo/ui'])
      this.messages.tell({ title: text('updates.done'), detail: named(changed), tone: 'ok', on: place(changed[0]!) })
    }
    if (failed.length === 0) return
    for (const { doc, why } of failed) logWarn(`${doc.rel} was not brought up to date: ${why}`)
    this.messages.tell({ title: text('updates.failed_for', { name: named(failed.map(({ doc }) => doc)) }), detail: text('updates.failed_hint'), tone: 'err', on: place(failed[0]!.doc) })
  }

  /** The changes stay unseen: with the next one they are looked at again. */
  private fail(root: string, entry: Entry, detail: string): void {
    if (entry.told === detail) return
    entry.told = detail
    this.messages.tell({ title: text('updates.failed', { name: path.basename(root) }), detail, tone: 'err' })
  }
}
