/** Taking what was asked for out of an agent's answer, which may have words and code fences around it. */

import { reason } from '../util/paths'

export type Fields = Record<string, unknown>

const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The first list of objects in an answer. */
export const jsonArray = (reply: string): Fields[] => findJson(reply, '[', (v) => Array.isArray(v) && v.every(isObject)) as Fields[]

/** The first object in an answer that has one of the `keys`. */
export const jsonObject = (reply: string, keys: readonly string[]): Fields => findJson(reply, '{', (v) => isObject(v) && keys.some((k) => k in v)) as Fields

/** How often to look further after brackets that are only part of the words. */
const MAX_TRIES = 50

function findJson(reply: string, open: '[' | '{', fits: (value: unknown) => boolean): unknown {
  let start = reply.indexOf(open)
  /** What is wrong with the largest part in brackets: that was meant to be the answer. */
  let worst = { length: 0, error: `no JSON ${open === '[' ? 'array' : 'object'} in the reply` }
  for (let tries = 0; start >= 0 && tries < MAX_TRIES; tries++) {
    const end = endOf(reply, start)
    const part = reply.slice(start, end ?? undefined)
    try {
      const value: unknown = JSON.parse(part)
      if (fits(value)) return value
    } catch (e) {
      if (part.length > worst.length && /^[[{]\s*["{[]/.test(part)) worst = { length: part.length, error: `the reply is not valid JSON: ${reason(e)}` }
    }
    start = reply.indexOf(open, start + 1)
  }
  throw new Error(worst.error)
}

/** Where what opens at `start` closes; null when it never does. */
function endOf(text: string, start: number): number | null {
  const mark = /"(?:[^"\\]|\\[^])*"|[[\]{}]/g
  mark.lastIndex = start
  let depth = 0
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    if (m[0] === '[' || m[0] === '{') depth++
    else if (m[0].length === 1 && --depth === 0) return mark.lastIndex
  }
  return null
}

const FENCE = /^\s*(```+|~~~+)\s*([\w-]*)\s*$/
/** What a whole document is fenced as; other languages are examples inside one. */
const DOCUMENT = /^(|md|markdown|ya?ml|text|txt)$/i

/** A Markdown or YAML answer without the fence and the words around it. A document that has fences inside stays whole. */
export function cleanText(reply: string): string {
  const lines = reply.trim().split('\n')
  const first = lines.findIndex((line) => FENCE.test(line))
  const [, fence, language] = FENCE.exec(lines[first] ?? '') ?? []
  if (fence && DOCUMENT.test(language!) && isChatter(lines.slice(0, first))) {
    const last = lines.findLastIndex((line, i) => i > first && line.trim() === fence)
    const rest = last < 0 ? [] : lines.slice(last + 1)
    if (isChatter(rest)) return `${lines.slice(first + 1, last < 0 ? undefined : last).join('\n').trim()}\n`
  }
  return `${lines.join('\n')}\n`
}

/** A sentence or two around the answer, nothing of a document. */
function isChatter(lines: string[]): boolean {
  const text = lines.join('\n').trim()
  return text.length < 500 && !/^\s*(#|[-*+] |\d+\. |[\w-]+:(\s|$)(?!.*[.:!]$))|\n\s*\n/m.test(text)
}
