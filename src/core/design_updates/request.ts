import type { Store } from '../store'
import type { Part } from './choices'
import type { Change } from './code_seen'
import { type Doc, documents, namesIn } from './documents'
import { declared, matters } from './matters'

/** Characters of all changes that are shown (about 6,000 tokens), and of one file. The agent can read the rest. */
const MOST_CHANGES = 24_000
const MOST_OF_FILE = 4000
/** Files that are only named after that. */
const MOST_NAMED = 80
/** Characters of diagrams that are shown whole. */
const MOST_READ = 16_000

/** What an agent is asked, and the documents it may change with its answer. */
export interface Request {
  prompt: string
  docs: Doc[]
}

/** null: nothing that changed concerns a document there is. */
export async function requestFor(store: Store, root: string, parts: readonly Part[], changes: readonly Change[]): Promise<Request | null> {
  if (changes.length === 0) return null
  const all = await documents(store, root, parts)
  const by = parts.map((part) => ({ part, docs: all.filter((doc) => doc.part === part) }))
  const telling = changes.filter((change) => by.some(({ part, docs }) => matters(part, change, docs)))
  const docs = by.flatMap(({ part, docs }) => (telling.some((change) => matters(part, change, docs)) ? docs : []))
  return docs.length === 0 ? null : { prompt: `${RULES}\n\n# Documents\n${docsText(docs, telling)}\n\n# What changed in the code\n${changesText(telling)}`, docs }
}

const RULES = `The code of this project changed, and its design documents must not say anything that is no longer true. Look at the changes below, find what they made wrong or incomplete in the documents, and correct exactly that.

- Most changes need nothing. Then answer with the one word NOTHING.
- Documents may be ahead of the code: what they plan and the code does not have yet stays. Take out only what these changes took out of the code.
- Add only what is of the kind and the detail a document already shows. Its language, its wording and its look stay.
- Make no new documents.
- You can only read. Read a document before you change it (search a long one for the place), and code only where the changes below do not say enough.

# Answer
Nothing but one block for each change. In a diagram (JSON) what is new or different, nodes and edges by their ids, each with only its new fields, and as \`remove\` the ids that go. A node that is new or changed names its code in \`data.code\`.
<<<<<<< .cosmo/diagrams/orders.json
{"nodes":[{"id":"Refund","type":"class","label":"Refund","data":{"code":["src/refund.ts"]}}],"edges":[{"source":"Order","target":"Refund","type":"association"}],"remove":["Voucher"]}
>>>>>>>
In any other file lines as they are in it now, enough of them to be there only once, and what comes in their place:
<<<<<<< contracts/shop.openapi.yaml
        total: { type: number }
=======
        total: { type: number }
        discount: { type: number }
>>>>>>>`

function docsText(docs: readonly Doc[], changes: readonly Change[]): string {
  const words = namesIn(changes.map(({ path, text }) => `${path} ${text}`).join('\n'))
  let room = MOST_READ
  return docs.map(({ rel, title, outline, reading, names }) => {
    const isNamed = reading !== null && reading.length <= room && [...names].some((name) => words.has(name))
    if (isNamed) room -= reading.length
    return isNamed ? `- \`${rel}\`, all of it:\n${reading}` : `- \`${rel}\` "${title}", ${outline}`
  }).join('\n')
}

function changesText(changes: readonly Change[]): string {
  let room = MOST_CHANGES
  const named: string[] = []
  const shown = changes.flatMap((change) => {
    const text = change.text.length <= MOST_OF_FILE ? change.text : `${cut(declared(change))}\n(only what it declares; the rest is in the file)`
    const whole = `## ${change.path} (${change.how})\n${text}`
    if (whole.length > room) {
      named.push(`${change.path} (${change.how})`)
      return []
    }
    room -= whole.length
    return [whole]
  })
  const more = named.length > MOST_NAMED ? `, and ${named.length - MOST_NAMED} more` : ''
  return [...shown, ...(named.length > 0 ? [`## Changed too, and not shown here\n${named.slice(0, MOST_NAMED).join(', ')}${more}`] : [])].join('\n\n')
}

function cut(lines: readonly string[]): string {
  let size = 0
  return lines.map((line) => line.slice(0, 200)).filter((line) => (size += line.length + 1) <= MOST_OF_FILE).join('\n')
}
