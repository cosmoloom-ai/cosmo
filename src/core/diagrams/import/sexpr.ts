import { Slices } from '../../util/slices'

/** An S-expression: a word or text, or a list of them. */
export type Sexpr = string | Sexpr[]

const PIECE = /\s+|([()])|"([^"\\]*(?:\\[^][^"\\]*)*)"?|([^\s()"]+)/g
const ESCAPED: Record<string, string> = { n: '\n', r: '\r', t: '\t' }
/** Deeper nesting is no KiCad file. */
const MAX_DEPTH = 256

/** The expressions of a text, and whether every bracket had its other half; null when nested too deep. */
export async function parseSexpr(text: string): Promise<{ items: Sexpr[]; balanced: boolean } | null> {
  const items: Sexpr[] = []
  const open: Sexpr[][] = [items]
  const slices = new Slices()
  let balanced = true
  let n = 0
  for (const [, bracket, quoted, word] of text.matchAll(PIECE)) {
    if (++n % 1024 === 0 && slices.over()) await slices.pause()
    const list = open.at(-1)!
    if (word !== undefined) list.push(word)
    else if (quoted !== undefined) list.push(quoted.includes('\\') ? quoted.replace(/\\([^])/g, (_, c: string) => ESCAPED[c] ?? c) : quoted)
    else if (bracket === '(') {
      if (open.length > MAX_DEPTH) return null
      const inner: Sexpr[] = []
      list.push(inner)
      open.push(inner)
    } else if (bracket) {
      if (open.length > 1) open.pop()
      else balanced = false
    }
  }
  return { items, balanced: balanced && open.length === 1 }
}

/** The word at `i` of a list. */
export function word(x: Sexpr | undefined, i: number): string | null {
  const w = Array.isArray(x) ? x[i] : undefined
  return typeof w === 'string' ? w : null
}

/** The lists in `x` that start with `name`: `(name …)`. */
export const kids = (x: Sexpr | undefined, name: string): Sexpr[][] => (Array.isArray(x) ? x.filter((c): c is Sexpr[] => Array.isArray(c) && c[0] === name) : [])

export const kid = (x: Sexpr | undefined, name: string): Sexpr[] | undefined =>
  Array.isArray(x) ? (x.find((c) => Array.isArray(c) && c[0] === name) as Sexpr[] | undefined) : undefined

/** `U1` of the `(ref "U1")` in `x`. */
export const value = (x: Sexpr | undefined, name: string): string | null => word(kid(x, name), 1)
