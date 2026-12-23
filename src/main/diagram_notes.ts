import { newId } from '../core/model'
import type { Store } from '../core/store'
import { fields, optNum, optStr, str } from '../core/util/fields'
import type { DiagramNote } from '../shared/diagrams'

/** With the worktree data, which git leaves out: notes are between the user and an agent. */
const FILE = 'worktrees/diagram-notes.json'

type Notes = Record<string, DiagramNote[]>

function read(raw: unknown): Notes {
  const lists = Object.entries(fields(raw)).map(([key, list]) => [key, (Array.isArray(list) ? list : []).map((item) => {
    const f = fields(item)
    return { id: str(f.id, ''), on: optStr(f.on), text: str(f.text, ''), sent: optNum(f.sent) }
  }).filter((note) => note.id && note.text)] as const)
  return Object.fromEntries(lists.filter(([, list]) => list.length > 0))
}

/** The notes on a diagram, oldest first. */
export const notesOf = (store: Store, key: string): DiagramNote[] => store.readJson(FILE, read)[key] ?? []

/** Changes the notes on a diagram and drops the empty lists. */
export function changeNotes(store: Store, key: string, change: (notes: DiagramNote[]) => DiagramNote[]): void {
  store.updateJson(FILE, read, (all) => {
    const next = change(all[key] ?? [])
    if (next.length > 0) all[key] = next
    else delete all[key]
  })
}

export const newNote = (on: string | null, text: string): DiagramNote => ({ id: newId('note'), on, text: text.trim(), sent: null })
