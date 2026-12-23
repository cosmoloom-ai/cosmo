/**
 * Takes entries out of a JSON file that belongs to someone else by cutting their text: numbers, spacing and the order of everything
 * else stay exactly as they were.
 */

const SPACE = /\s*/y
const STRING = /"(?:\\.|[^"\\])*"/y
const LITERAL = /[^\s,:[\]{}"]+/y

interface Member {
  key: string
  start: number
  valueStart: number
  end: number
}

/** The end of what `pattern` matches at `i`. */
function skip(text: string, pattern: RegExp, i: number): number {
  pattern.lastIndex = i
  return i + (pattern.exec(text)?.[0].length ?? 0)
}

/** The end of the JSON value at `i`. */
function valueEnd(text: string, i: number): number {
  let depth = 0
  do {
    const c = text[i]!
    if (c === '"') i = skip(text, STRING, i)
    else if (/[\s,:]/.test(c)) i++
    else if ('{['.includes(c)) [i, depth] = [i + 1, depth + 1]
    else if ('}]'.includes(c)) [i, depth] = [i + 1, depth - 1]
    else i = skip(text, LITERAL, i)
  } while (depth > 0)
  return i
}

/** The members of the object that opens at `i`. */
function membersOf(text: string, i: number): Member[] {
  const members: Member[] = []
  i = skip(text, SPACE, i + 1)
  while (text[i] !== '}') {
    const start = i
    const keyEnd = skip(text, STRING, i)
    const valueStart = skip(text, SPACE, skip(text, SPACE, keyEnd) + 1)
    const end = valueEnd(text, valueStart)
    members.push({ key: JSON.parse(text.slice(start, keyEnd)) as string, start, valueStart, end })
    i = skip(text, SPACE, end)
    if (text[i] === ',') i = skip(text, SPACE, i + 1)
  }
  return members
}

/** `text` (valid JSON) without the entry at `path`; `null` when it has none. */
export function jsonWithout(text: string, path: string[]): string | null {
  let at = skip(text, SPACE, 0)
  for (const [depth, key] of path.entries()) {
    if (text[at] !== '{') return null
    const members = membersOf(text, at)
    const i = members.findLastIndex((m) => m.key === key)
    const member = members[i]
    if (!member) return null
    if (depth < path.length - 1) {
      at = member.valueStart
      continue
    }
    const [previous, next] = [members[i - 1], members[i + 1]]
    const [from, to] = next ? [member.start, next.start] : previous ? [previous.end, member.end] : [at + 1, skip(text, SPACE, member.end)]
    const cut = text.slice(0, from) + text.slice(to)
    // An earlier entry with the same name would take its place.
    return jsonWithout(cut, path) ?? cut
  }
  return null
}
