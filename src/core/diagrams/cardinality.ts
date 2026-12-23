/** How many of a thing one end of a relationship allows. */
export type Cardinality = 'one' | 'zero_one' | 'one_many' | 'zero_many'

const UNBOUNDED = /[*nm+]|many|more/i
const OPTIONAL = /^\s*(0|zero)|[?*]\s*$|optional/i

/** What a written cardinality means: `1`, `0..1`, `1..*`, `N`, `one or more`, `1..5`. Nothing written is one. */
export function readCardinality(text: string | null | undefined): Cardinality {
  const words = (text?.trim() || '1')
    .toLowerCase()
    .replace(/\bone\b/g, '1')
    .replace(/\bzero\b/g, '0')
  const most = UNBOUNDED.test(words) ? Infinity : Math.max(1, ...(words.match(/\d+/g) ?? []).map(Number))
  // "*" alone is any number, "N" at least one
  const optional = OPTIONAL.test(words) && !/^[1-9]/.test(words)
  return most > 1 ? (optional ? 'zero_many' : 'one_many') : optional ? 'zero_one' : 'one'
}
