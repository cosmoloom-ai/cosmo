/** Conflict blocks in a text: where they are, their sides, and the text with one resolved. Runs without Node. */

/** One conflict block, by 0-based line numbers of its markers. */
export interface Block {
  start: number
  /** The `|||||||` line (diff3 conflict style). */
  base: number | null
  separator: number
  end: number
  /** What follows the markers: `HEAD`, the branch or commit being merged. */
  current_label: string
  incoming_label: string
}

/** A block's parts, as lines without their endings. */
export interface Sections {
  current: string[]
  base: string[] | null
  incoming: string[]
}

/** The side a block is resolved to; `both` is the current one, then the incoming one. */
export type Choice = 'current' | 'incoming' | 'both'

/** Lines with their endings, so that joining them gives the text back. */
const rawLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

const bare = (line: string): string => line.replace(/\r?\n$/, '')

/**
 * Whether a line is the marker of `sign`, and its label. Markers have exactly seven signs: the longer ones belong to a conflict
 * inside the common ancestor, which is part of its text.
 */
function label(line: string, sign: string): string | null {
  const text = bare(line)
  return text.startsWith(sign.repeat(7)) && (text.length === 7 || text[7] === ' ') ? text.slice(8).trim() : null
}

function blocksOf(lines: string[]): Block[] {
  const found: Block[] = []
  let open: Omit<Block, 'separator' | 'end' | 'incoming_label'> | null = null
  let separator: number | null = null
  lines.forEach((line, i) => {
    const current = label(line, '<')
    if (current !== null) {
      open = { start: i, base: null, current_label: current }
      separator = null
      return
    }
    if (!open) return
    const incoming = label(line, '>')
    if (incoming !== null) {
      if (separator !== null) found.push({ ...open, separator, end: i, incoming_label: incoming })
      open = null
    } else if (separator === null && label(line, '|') !== null) open.base = i
    // Only the first one: a later one is a line of the incoming text (a heading's underline).
    else if (separator === null && bare(line) === '=======') separator = i
  })
  return found
}

/** Every complete conflict block, in order. */
export const blocks = (text: string): Block[] => blocksOf(rawLines(text))

/** Any conflict marker left in the text. */
export const hasMarkers = (text: string): boolean => /^(?:<{7}|>{7}|\|{7})(?: |\r?$)|^={7}\r?$/m.test(text)

/** A block's lines in the text: what is between its markers. */
function parts<T>(lines: T[], block: Block): { current: T[]; base: T[] | null; incoming: T[] } {
  return {
    current: lines.slice(block.start + 1, block.base ?? block.separator),
    base: block.base === null ? null : lines.slice(block.base + 1, block.separator),
    incoming: lines.slice(block.separator + 1, block.end)
  }
}

/** The current, base and incoming lines of a block. */
export const sections = (text: string, block: Block): Sections => parts(rawLines(text).map(bare), block)

/** The text with block `index` (null: every block) replaced by the chosen side; null when there is no such block. */
export function resolve(text: string, index: number | null, choice: Choice): string | null {
  const lines = rawLines(text)
  const all = blocksOf(lines)
  const chosen = index === null ? all : all.slice(index, index + 1)
  if (index !== null && !chosen.length) return null

  const out: string[] = []
  let at = 0
  for (const block of chosen) {
    const { current, incoming } = parts(lines, block)
    out.push(...lines.slice(at, block.start), ...(choice === 'incoming' ? [] : current), ...(choice === 'current' ? [] : incoming))
    at = block.end + 1
  }
  return [...out, ...lines.slice(at)].join('')
}

/** The next (or previous) of `total` positions, going round; from no position, the first (or last). */
export function nextIndex(current: number | null, back: boolean, total: number): number | null {
  if (total === 0) return null
  if (current === null || current >= total) return back ? total - 1 : 0
  return (current + (back ? total - 1 : 1)) % total
}
