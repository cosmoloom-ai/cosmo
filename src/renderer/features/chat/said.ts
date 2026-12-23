import { PAGE_END } from '../../../core/browser/marks'
import type { SaidPage } from './cards'

/** What the user said, taken apart as `messageOf` and the notes on code put it together: so that a message shows what it is about, not how it was written for the agent. */
export interface Said {
  /** What it answers to, quoted above it. */
  reply: string | null
  text: string
  notes: SaidNote[]
  /** What they marked in a page of the browser, and errors of it. */
  pages?: SaidPage[]
  files: string[]
}

/** A note on lines of a file. */
export interface SaidNote {
  path: string
  /** `12` or `12-18`; empty: the file as a whole. */
  lines: string
  body: string
}

const NOTE = /^File: (.+)\n(?:Scope: file|Lines?: (\d+(?:-\d+)?))\nUser comment: "(.*)"$/
/** As `marksText` and `errorsText` of the browser write them. */
const PAGE = /^The user pointed at (?:an element|elements) of the page (\S+) \([^\n]+\):\n/
const PAGE_ERRORS = /^Errors of the page (\S+):\n/
const MENTION = /^@(?:"([^"\n]+)"|(\S+))$/
const ESCAPED: Record<string, string> = { n: '\n', r: '\r' }
const plain = (text: string): string => text.replace(/\\(.)/g, (_, c: string) => ESCAPED[c] ?? c)

/** What a message answers to and the files that went with it, apart from the paragraphs between them. */
function apart(message: string): { reply: string | null; files: string[]; parts: string[] } {
  const parts = message.split('\n\n')
  const answers = parts.length > 1 && parts[0]!.split('\n').every((line) => line.startsWith('> ') || line === '>')
  const reply = answers ? parts.shift()!.replace(/^> ?/gm, '') : null
  const files = parts.at(-1)!.split('\n').map((line) => MENTION.exec(line))
  if (!files.every(Boolean)) return { reply, files: [], parts }
  return { reply, files: files.map((file) => file![1] ?? file![2]!), parts: parts.slice(0, -1) }
}

/** A message as it was before it was sent, to write on: notes and marks stay in its text, as there is nothing to change them with. */
export function draftFrom(message: string): { text: string; files: string[]; reply: string | null } {
  const { parts, ...rest } = apart(message)
  return { ...rest, text: parts.join('\n\n') }
}

export function saidOf(message: string): Said {
  const { parts, reply, files } = apart(message)
  const said: Said = { reply, text: '', notes: [], files }
  const words: string[] = []
  for (const part of parts) {
    const note = NOTE.exec(part)
    const page = PAGE.exec(part)
    const errors = PAGE_ERRORS.exec(part)
    if (page) (said.pages ??= []).push({ url: page[1]!, notes: marksIn(part.slice(page[0].length)) })
    else if (errors) (said.pages ??= []).push({ url: errors[1]!, isErrors: true, notes: part.slice(errors[0].length).split('\n').map((line) => ({ note: line.replace(/^- /, ''), place: '' })) })
    else if (said.pages && part === PAGE_END) continue
    else if (note) said.notes.push({ path: note[1]!, lines: note[2] ?? '', body: plain(note[3]!) })
    else words.push(part)
  }
  said.text = words.join('\n\n')
  return said
}

/** The numbered notes, each with the component and file it is about; what else an agent needs of the element stays out. */
const marksIn = (text: string): SaidPage['notes'] => text.split(/^(?=\d+\. )/m).map((one) => {
  const [note, ...lines] = one.replace(/^\d+\. /, '').trimEnd().split(/\n   (?=(?:Element|Component|Selector|Styles|Picture): )/)
  return { note: note!.replaceAll('\n   ', '\n'), place: lines.find((line) => line.startsWith('Component: '))?.slice('Component: '.length) ?? '' }
})
