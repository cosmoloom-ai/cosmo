import { newId } from '../../core/model'
import type { Store } from '../../core/store'
import { fields, optNum, str } from '../../core/util/fields'
import type { ScreenNote } from '../../shared/screens'

/** With the worktree data, which git leaves out: notes are between the user and an agent. */
const FILE = 'worktrees/screen-notes.json'

type Notes = Record<string, ScreenNote[]>

function read(raw: unknown): Notes {
  return Object.fromEntries(Object.entries(fields(raw)).map(([screen, list]) => [screen, (Array.isArray(list) ? list : []).map((item): ScreenNote => {
    const f = fields(item)
    const [x, y] = [optNum(f.x), optNum(f.y)]
    return { id: str(f.id, ''), at: x === null || y === null ? null : { x, y }, on: str(f.on, ''), text: str(f.text, ''), sent: optNum(f.sent) }
  }).filter(({ id, text }) => id && text)]))
}

const flat = ({ at, ...note }: ScreenNote) => ({ ...note, x: at?.x ?? null, y: at?.y ?? null })

/** The notes on every screen, oldest first. */
export const notes = (store: Store): Notes => store.readJson(FILE, read)

export function changeNotes(store: Store, screen: string, change: (notes: ScreenNote[]) => ScreenNote[]): void {
  store.updateJson<Record<string, unknown>, void>(FILE, (raw) => ({ ...fields(raw) }), (all) => {
    const next = change(read(all)[screen] ?? [])
    if (next.length) all[screen] = next.map(flat)
    else delete all[screen]
  })
}

export const newNote = (at: ScreenNote['at'], on: string, text: string): ScreenNote => ({ id: newId('note'), at, on, text: text.trim(), sent: null })

export const markSent = (store: Store, screen: string, ids: readonly string[]): void =>
  changeNotes(store, screen, (all) => all.map((note) => (ids.includes(note.id) ? { ...note, sent: Math.floor(Date.now() / 1000) } : note)))

/** A request with the notes the user put on the screen. */
export function notesText(store: Store, screen: string, request: string, ids: readonly string[]): string {
  const chosen = (notes(store)[screen] ?? []).filter(({ id }) => ids.includes(id))
  const lines = chosen.map(({ at, on, text }, n) => `${n + 1}. ${at ? `At ${on || 'the place'} (${at.x}, ${at.y} px from the top left of the page): ` : 'The whole screen: '}${text}`)
  return [request.trim(), lines.length ? `Notes of the user on this screen:\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n')
}
