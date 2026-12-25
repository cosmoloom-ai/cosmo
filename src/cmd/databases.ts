import { reader } from '../core/databases/reader'
import { type Context, pad } from './context'

const FILE = 'sessions.db'
const ROWS = 20

interface Wanted {
  words: string[]
  file: string | null
  find: string | null
  from: number | null
  limit: number | null
}

/** The databases Cosmo keeps in the project the command runs in; with the name of a table, its rows. */
export function database(c: Context, { words: [table], file, find, from, limit }: Wanted): void {
  const dir = c.workspaceStore().runsDir()
  if (table === undefined) {
    const all = reader.list(dir)
    c.answer(all, () => {
      if (all.length === 0) c.say('no databases here yet')
      for (const { name, bytes, tables, error } of all) {
        c.say(`${pad(name, 24)} ${bytes.toLocaleString('en-US')} bytes${error ? `, cannot be read: ${error}` : ''}`)
        for (const one of tables) c.say(`  ${pad(one.name, 22)} ${one.rows.toLocaleString('en-US')} rows`)
      }
    })
    return
  }
  const { columns, total, rows } = reader.rows(dir, file ?? FILE, { table, from: from ?? 0, most: limit ?? ROWS, sort: null, find: find ?? '' })
  c.answer({ columns, total, rows: rows.map(({ cells }) => cells) }, () => {
    c.say(columns.join('\t'))
    for (const { cells } of rows) c.say(cells.map((cell) => (cell ?? '').replace(/\s+/g, ' ')).join('\t'))
    c.say(`${rows.length} of ${total.toLocaleString('en-US')} rows`)
  })
}
