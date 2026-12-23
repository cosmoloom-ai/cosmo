import { at, listAt, strAt } from '../gh/shape'

/** Jira Cloud's rich text (Atlassian Document Format) as Markdown-like text. */
export const fromAdf = (doc: unknown): string => blocks(doc).join('\n\n')

const children = (node: unknown): unknown[] => listAt(node, 'content')

function blocks(node: unknown): string[] {
  switch (strAt(node, 'type')) {
    case 'doc':
    case 'panel':
    case 'expand':
    case 'nestedExpand':
    case 'layoutSection':
    case 'layoutColumn':
      return children(node).flatMap(blocks)
    case 'blockquote':
      return [children(node).flatMap(blocks).join('\n\n').replace(/^/gm, '> ')]
    case 'heading':
      return [`${'#'.repeat(Number(at(node, 'attrs.level')) || 1)} ${inline(node)}`]
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
    case 'decisionList':
      return [listItems(node)]
    case 'codeBlock':
      return [`\`\`\`${strAt(node, 'attrs.language')}\n${inline(node)}\n\`\`\``]
    case 'table':
      return [children(node).map(row).join('\n')]
    case 'rule':
      return ['---']
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return ['[attachment]']
    default: {
      const text = inline(node)
      return text ? [text] : []
    }
  }
}

function listItems(list: unknown): string {
  const type = strAt(list, 'type')
  const from = Number(at(list, 'attrs.order')) || 1
  const mark = (item: unknown, i: number): string => {
    if (type === 'orderedList') return `${from + i}. `
    if (type === 'taskList') return strAt(item, 'attrs.state') === 'DONE' ? '- [x] ' : '- [ ] '
    return '- '
  }
  return children(list)
    .map((item, i) => {
      // Task items hold text, list items hold blocks.
      const text = type === 'taskList' || type === 'decisionList' ? inline(item) : children(item).flatMap(blocks).join('\n')
      return mark(item, i) + text.replaceAll('\n', '\n  ')
    })
    .join('\n')
}

const row = (cells: unknown): string => `| ${children(cells).map((cell) => children(cell).flatMap(blocks).join(' ').replaceAll('\n', ' ')).join(' | ')} |`

function inline(node: unknown): string {
  switch (strAt(node, 'type')) {
    case 'text':
      return link(node)
    case 'hardBreak':
      return '\n'
    case 'mention':
    case 'status':
      return strAt(node, 'attrs.text')
    case 'emoji':
      return strAt(node, 'attrs.text') || strAt(node, 'attrs.shortName')
    case 'date':
      return day(at(node, 'attrs.timestamp'))
    case 'inlineCard':
      return strAt(node, 'attrs.url')
    default:
      return children(node).map(inline).join('')
  }
}

/** Text with a link keeps its address when that is not the text itself. */
function link(node: unknown): string {
  const text = strAt(node, 'text')
  const href = listAt(node, 'marks').map((m) => (strAt(m, 'type') === 'link' ? strAt(m, 'attrs.href') : '')).find(Boolean)
  return href && href !== text ? `[${text}](${href})` : text
}

function day(timestamp: unknown): string {
  const date = new Date(Number(timestamp))
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

/** Plain text as a document: a blank line starts a paragraph, other line breaks stay. */
export function toAdf(text: string): unknown {
  const paragraphs = text.replaceAll('\r\n', '\n').split(/\n\s*\n/).filter((p) => p.trim())
  const lines = (p: string): unknown[] => p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])])
  return { type: 'doc', version: 1, content: paragraphs.map((p) => ({ type: 'paragraph', content: lines(p) })) }
}
