import type { Completion, CompletionSource } from '@codemirror/autocomplete'
import { t } from '../../../lib/i18n'
import type { Doc } from '../doc'

interface Block {
  /** Its text is `md.slash_<id>`. */
  id: string
  aliases: string
  insert: string
  /** Where the cursor goes, from the end of `insert`. */
  back?: number
}

const BLOCKS: readonly Block[] = [
  { id: 'h1', aliases: 'heading title #', insert: '# ' },
  { id: 'h2', aliases: 'heading ##', insert: '## ' },
  { id: 'h3', aliases: 'heading ###', insert: '### ' },
  { id: 'text', aliases: 'paragraph body plain', insert: '' },
  { id: 'bullets', aliases: 'list unordered ul -', insert: '- ' },
  { id: 'numbers', aliases: 'list ordered ol 1.', insert: '1. ' },
  { id: 'checklist', aliases: 'todo task checkbox list', insert: '- [ ] ' },
  { id: 'quote', aliases: 'blockquote >', insert: '> ' },
  { id: 'code', aliases: 'fence ```', insert: '```\n\n```\n', back: 5 },
  { id: 'divider', aliases: 'rule line hr ---', insert: '---\n' },
  { id: 'table', aliases: 'grid columns', insert: '| A | B |\n| --- | --- |\n|  |  |\n' },
  { id: 'mermaid', aliases: 'diagram flowchart chart', insert: '```mermaid\nflowchart TD\n  A --> B\n```\n', back: 5 },
  { id: 'details', aliases: 'collapsible summary toggle', insert: '<details>\n<summary></summary>\n\n\n\n</details>\n', back: 28 },
  { id: 'math', aliases: 'formula latex equation $$', insert: '$$\n\n$$\n', back: 4 },
  { id: 'image', aliases: 'picture img', insert: '![](image.png)', back: 1 }
]

const toCompletion = ({ id, insert, back = 0 }: Block): Completion => ({
  label: t(`md.slash_${id}`),
  detail: insert.trim().split('\n', 1)[0]!.slice(0, 14),
  apply: (view, _completion, from, to) => view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length - back }, userEvent: 'input.complete' })
})

/** `/` at the start of a line in a Markdown file offers its blocks. */
export const slashBlocks = (doc: Doc): CompletionSource => (context) => {
  if (!/\.(md|markdown|mdx)$/i.test(doc.path)) return null
  const typed = context.matchBefore(/^\s*\/[^\s/]*/)
  if (!typed) return null
  const query = typed.text.trimStart().slice(1).toLocaleLowerCase()
  const found = BLOCKS.filter(({ id, aliases }) => `${t(`md.slash_${id}`)} ${id} ${aliases}`.toLocaleLowerCase().split(' ').some((word) => word.startsWith(query)))
  return found.length ? { from: typed.to - query.length - 1, options: found.map(toCompletion), filter: false } : null
}
