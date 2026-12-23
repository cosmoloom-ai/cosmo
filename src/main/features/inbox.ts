import { Gate } from '../../core/gates'
import * as gates from '../../core/gates'
import * as inbox from '../../core/inbox'
import type { InboxItem } from '../../core/inbox'
import { LOCALES, table } from '../../core/i18n'
import type { RunInfo } from '../../core/orchestrator'
import { APPROVE, DENY } from '../../core/session'
import type { Store } from '../../core/store'
import type { Inbox, InboxQuery, Letter, LetterKind, LetterText } from '../../shared/inbox'
import type { Ask } from '../../shared/work'
import type { App } from '../app'
import { askLine } from '../asking'
import { snapshot } from '../ipc/live'
import { text } from '../text'
import { askOf } from '../work'

/** Letters shown at most; a search finds the others. */
const MOST = 300

/** The session a letter is from, while it is known. */
type RunOf = (run: string) => RunInfo | null

/** What Cosmo itself wrote as the answer to a permission, in the language of that time, and whether it was yes. */
const OWN: Record<string, boolean | null> = { 'permission.allowed_once': true, 'permission.denied': false, 'permission.in_terminal': null }
const verdicts = new Map<string, boolean | null>([[APPROVE, true], [DENY, false]])
function verdictOf(reply: string | null): Pick<Letter, 'reply' | 'verdict'> {
  if (verdicts.size === 2) for (const [code] of LOCALES) for (const [key, verdict] of Object.entries(OWN)) verdicts.set(table('core', code)[key]!, verdict)
  if (reply === null || !verdicts.has(reply)) return { reply, verdict: null }
  const verdict = verdicts.get(reply)!
  return { reply: verdict === null ? text('permission.in_terminal') : null, verdict }
}

const kindOf = (item: InboxItem): LetterKind => (item.permission ? 'permission' : item.kind)

/** Who wrote it: the session by its title, of a crew the member too. */
function senderOf(run_id: string | null, from: string, runOf: RunOf): Pick<Letter, 'from' | 'agent' | 'run_id'> {
  const run = run_id === null ? null : runOf(run_id)
  return { run_id, agent: run?.agent ?? null, from: run ? [run.crew_id && run.role, run.title].filter(Boolean).join(' · ') : from }
}

export function letterOf(root: string, item: InboxItem, runOf: RunOf): Letter {
  const ask = askOf(item)
  return {
    root, id: item.id, kind: kindOf(item), waits: item.state === 'open' && ask !== null, archived: item.state === 'archived', ...senderOf(item.run_id, item.from, runOf),
    title: item.permission && ask ? askLine(ask) : item.title || item.body.split('\n', 1)[0]!, created: item.created, ...verdictOf(item.reply)
  }
}

const decisionOf = (root: string, gate: Gate, runOf: RunOf): Letter => ({
  root, id: gate.id, kind: 'decision', waits: Gate.isOpen(gate), archived: !Gate.isOpen(gate),
  ...senderOf(gate.run_id, [gate.from, gate.task && text('gates.task', { task: gate.task })].filter(Boolean).join(' · '), runOf), title: gate.question, created: gate.created, reply: gate.answer, verdict: null
})
const askOfGate = (gate: Gate): Ask | null => (Gate.isOpen(gate) ? { item: gate.id, kind: 'question', tool: null, text: gate.question, command: null, options: gate.options } : null)

/** Whether every word of the search is in it. */
function finds(words: readonly string[], ...texts: string[]): boolean {
  const all = texts.join('\n').toLocaleLowerCase()
  return words.every((word) => all.includes(word))
}

/** The letters of one workspace that a query shows, those that wait first, then the newest. */
export function lettersOf(root: string, store: Store, { show, search }: InboxQuery, runOf: RunOf): Letter[] {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const found = (letter: Letter, ...more: string[]): Letter[] => (finds(words, letter.title, letter.from, letter.reply ?? '', ...more) ? [letter] : [])
  const items = inbox.load(store).flatMap((item) => found(letterOf(root, item, runOf), item.body))
  const decisions = gates.load(store).flatMap((gate) => found(decisionOf(root, gate, runOf)))
  return [...items, ...decisions]
    .filter((letter) => (show === 'archived' ? letter.archived : !letter.archived && (show === 'all' || letter.waits)))
    .sort((a, b) => Number(b.waits) - Number(a.waits) || b.created - a.created)
}

/** It is in no archive, and nobody waits for the user in it. */
const isDone = (item: InboxItem): boolean => item.state !== 'archived' && !(item.state === 'open' && askOf(item))

/** Everything agents asked or reported, in all open workspaces. */
export const inboxFeature = (app: App) => {
  const storeOf = (root: string): Store => app.workspaces.get(root).ws.store
  const runOf = (root: string): RunOf => (id) => app.sessions.run(root, id)

  return {
    call: {
      /** Answers it: an agent's question goes to the agent, a decision to the plan. */
      answer(root: string, id: string, kind: LetterKind, reply: string): void {
        if (kind === 'decision') gates.resolve(storeOf(root), id, reply, 'user')
        else app.sessions.of(root).answer(id, reply)
      },
      archive: (root: string, id: string, archived: boolean): void => void inbox.update(storeOf(root), id, (item) => {
        item.state = archived ? 'archived' : item.reply === null && (item.kind === 'question' || item.kind === 'approval') ? 'open' : 'answered'
      }),
      /** Puts away all that wait for nothing, in every open workspace; how many. */
      archiveRead: (): number => app.workspaces.all().reduce((n, { ws }) => n + inbox.updateWhere(ws.store, isDone, (item) => {
        item.state = 'archived'
      }), 0),
      remove: (root: string, id: string): void => void inbox.removeWhere(storeOf(root), (item) => item.id === id),
      /** What "Delete all" would delete, by workspace: what is archived, or else what is answered or waits for nothing. */
      deletable: (archived: boolean): Record<string, string[]> => Object.fromEntries(app.workspaces.all().map(({ root, ws }) => [root, inbox.load(ws.store).filter(archived ? ({ state }) => state === 'archived' : isDone).map(({ id }) => id)])),
      /** Deletes these for good, as the user was asked; one that began to wait for an answer meanwhile stays. */
      removeAll: (doomed: Record<string, string[]>): number => Object.entries(doomed).reduce((n, [root, ids]) => n + inbox.removeWhere(storeOf(root), (item) => ids.includes(item.id) && !(item.state === 'open' && askOf(item))), 0)
    },
    live: {
      list: snapshot<InboxQuery, Inbox>((query) => {
        const all = app.workspaces.all()
        const groups = all.map(({ root, ws }) => ({ root, letters: lettersOf(root, ws.store, query, runOf(root)) })).filter(({ letters }) => letters.length)
        let room = MOST
        const shown = groups.map(({ root, letters }) => {
          const kept = letters.slice(0, room)
          room -= kept.length
          return { root, letters: kept }
        })
        const waiting = all.reduce((n, { root, ws }) => n + lettersOf(root, ws.store, { show: 'open', search: '' }, runOf(root)).length, 0)
        return { groups: shown.filter(({ letters }) => letters.length), waiting, more: groups.reduce((n, { letters }) => n + letters.length, 0) - (MOST - room) }
      }, (_query, changed) => {
        const stops = [app.sessions.on('inbox', changed), app.workspaces.on('change', changed)]
        return () => stops.forEach((stop) => stop())
      }),
      /** All of one; null when it is gone. */
      letter: snapshot<{ root: string; id: string }, LetterText | null>(({ root, id }) => {
        const item = inbox.load(storeOf(root)).find((one) => one.id === id)
        if (item) return { ...letterOf(root, item, runOf(root)), body: item.body, ask: item.state === 'open' ? askOf(item) : null }
        const gate = gates.load(storeOf(root)).find((one) => one.id === id)
        return gate ? { ...decisionOf(root, gate, runOf(root)), body: '', ask: askOfGate(gate) } : null
      }, ({ root }, changed) => app.sessions.on('inbox', (at) => {
        if (at.root === root) changed()
      }))
    }
  }
}
