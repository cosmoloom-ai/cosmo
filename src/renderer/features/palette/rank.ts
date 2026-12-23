/** How well a query fits a name; smaller is better, null not at all. */
export type Fit = number | null

/** The letters without their marks, so that `calisma` finds Çalışma. */
const plain = (text: string): string => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i')

const WORDS = /[\s/\\._:#()-]+/

/**
 * The name itself, its start, the start of a word in it, anywhere in it, its letters in order; then the same for what is said
 * about it. A name that has the words always comes before one that only is described by them.
 */
export function fit(query: string, name: string, about = ''): Fit {
  const wanted = plain(query.trim())
  if (!wanted) return 0
  const text = plain(name)
  if (text === wanted) return 0
  if (text.startsWith(wanted)) return 1
  const words = text.split(WORDS)
  const parts = wanted.split(/\s+/)
  if (parts.every((part) => words.some((word) => word.startsWith(part)))) return 2
  if (parts.every((part) => text.includes(part))) return 3
  if (isShort(wanted, words)) return 4
  const said = plain(about)
  if (said && parts.every((part) => said.includes(part) || text.includes(part))) return 5
  return wanted.length > 1 && inOrder(wanted.replaceAll(' ', ''), text) ? 6 : null
}

/** `nt` for New task. */
const isShort = (wanted: string, words: readonly string[]): boolean => wanted.length > 1 && words.map((word) => word[0] ?? '').join('').startsWith(wanted)

/** The letters come in order, close to each other: `chkout` in checkout, but not letters strewn over a whole sentence. */
function inOrder(letters: string, text: string): boolean {
  for (let start = text.indexOf(letters[0]!); start >= 0; start = text.indexOf(letters[0]!, start + 1)) {
    let at = start
    let i = 1
    for (; i < letters.length; i++) {
      at = text.indexOf(letters[i]!, at + 1)
      if (at < 0) return false
    }
    if (at - start < letters.length * 2) return true
  }
  return false
}

export interface Ranked {
  id: string
  group: string
  name: string
  about?: string
  /** Found already, in this order (files): it is listed as well as this. */
  fits?: number
}

/** What fits, in groups; the group with the best row is first, and within a row's rank what was used last. */
export function rank<T extends Ranked>(items: readonly T[], query: string, usedAt: (id: string) => number, most: number): T[] {
  const found = items.flatMap((item) => {
    const how = item.fits ?? fit(query, item.name, item.about)
    return how === null ? [] : [{ item, how, used: usedAt(item.id) }]
  })
  const best = new Map<string, number>()
  for (const { item: { group }, how, used } of found) best.set(group, Math.min(best.get(group) ?? Infinity, how - (used > 0 ? 0.5 : 0)))
  const order = [...best.keys()]
  return found.toSorted((a, b) => best.get(a.item.group)! - best.get(b.item.group)! || order.indexOf(a.item.group) - order.indexOf(b.item.group) || a.how - b.how || b.used - a.used).slice(0, most).map(({ item }) => item)
}
