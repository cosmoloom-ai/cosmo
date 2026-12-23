import type { TaskDraft } from './tasks'

/**
 * Tasks out of a Markdown text: a checklist, a list, or headings with text under them, as people write plans. Headings above lists are
 * chapters: the lists under them are the tasks. What is written under a task belongs to it.
 */
export function tasksFromMarkdown(source: string): TaskDraft[] {
  const lines = source.replace(/\r\n?/g, '\n').replace(/^---\n[^]*?\n---\n/, '').split('\n')
  const items = readItems(lines)
  if (items.some(({ box }) => box !== null)) return build(lines, items.filter(({ box, depth }, at) => box !== null || (depth === 0 && !holdsBoxes(items, at))))
  const headings = readHeadings(lines)
  // Headings with a list each are chapters; headings that mostly hold text are the tasks themselves.
  const withLists = headings.filter(({ from, to }) => items.some(({ line }) => line > from && line < to))
  if (items.length && (!headings.length || withLists.length * 2 >= headings.length)) return build(lines, items)
  const deepest = Math.max(...headings.map(({ level }) => level))
  return headings.filter(({ level }) => level === deepest).map(({ title, from, to }) => ({ title, ...body(lines.slice(from + 1, to)) }))
}

interface Item {
  line: number
  depth: number
  title: string
  /** null: it has no checkbox. */
  box: boolean | null
}

const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(\S.*)$/

function readItems(lines: readonly string[]): Item[] {
  const items: Item[] = []
  let inCode = false
  const indents: number[] = []
  for (const [line, text] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(text)) inCode = !inCode
    const found = inCode ? null : LIST_ITEM.exec(text)
    if (!found) {
      if (/^\S/.test(text)) indents.length = 0
      continue
    }
    const indent = found[1]!.replaceAll('\t', '    ').length
    while (indents.length && indents.at(-1)! >= indent) indents.pop()
    items.push({ line, depth: indents.length, title: plain(found[3]!), box: found[2] === undefined ? null : found[2] !== ' ' })
    indents.push(indent)
  }
  return items
}

/** Whether an item is only the title of checkboxes under it. */
const holdsBoxes = (items: readonly Item[], at: number): boolean => {
  const next = items.slice(at + 1).findIndex(({ depth }) => depth <= items[at]!.depth)
  return items.slice(at + 1, next < 0 ? undefined : at + 1 + next).some(({ box }) => box !== null)
}

/** Each top item with what is under it: deeper items are its criteria, the rest its text. */
function build(lines: readonly string[], items: readonly Item[]): TaskDraft[] {
  const least = Math.min(...items.map(({ depth }) => depth))
  const tops = items.filter(({ depth }) => depth === least)
  return tops.map(({ line, title, box }, at) => {
    const end = tops[at + 1]?.line ?? lines.length
    const under: string[] = []
    for (const text of lines.slice(line + 1, end)) {
      if (/^#{1,6}\s/.test(text) || (/^\S/.test(text) && !LIST_ITEM.test(text) && !under.length)) break
      if (/^\S/.test(text) && !LIST_ITEM.test(text) && under.at(-1)?.trim() === '') break
      under.push(text)
    }
    return { title, ...body(under), ...(box && { status: 'done' as const }) }
  })
}

function body(lines: readonly string[]): Pick<TaskDraft, 'detail' | 'criteria'> {
  const items = readItems(lines)
  const least = Math.min(...items.map(({ depth }) => depth))
  const criteria = items.filter(({ depth }) => depth === least)
  const own = new Set(criteria.map(({ line }) => line))
  const kept = lines.filter((_, line) => !own.has(line))
  const indent = Math.min(...kept.filter((text) => text.trim()).map((text) => /^\s*/.exec(text)![0].length))
  return { detail: kept.map((text) => text.slice(Number.isFinite(indent) ? indent : 0)).join('\n').trim(), criteria: criteria.map(({ title }) => title) }
}

function readHeadings(lines: readonly string[]): { title: string; level: number; from: number; to: number }[] {
  let inCode = false
  const found = lines.flatMap((text, from) => {
    if (/^\s*(```|~~~)/.test(text)) inCode = !inCode
    const heading = inCode ? null : /^(#{1,6})\s+(.+?)\s*#*$/.exec(text)
    return heading ? [{ title: plain(heading[2]!), level: heading[1]!.length, from }] : []
  })
  return found.map((heading, at) => ({ ...heading, to: found[at + 1]?.from ?? lines.length }))
}

/** A title without the marks of Markdown. */
const plain = (text: string): string =>
  text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(?<![\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, '$1').replace(/~~(.+?)~~/g, '$1').replaceAll('`', '').trim()
