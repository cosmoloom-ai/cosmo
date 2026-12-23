import type { Diagram } from './model'

/** Letters without their accents (`Çıkış` → `Cikis`); what has no Latin letter below it stays. */
export const withoutAccents = (text: string): string => text.replaceAll('ı', 'i').normalize('NFD').replace(/\p{M}/gu, '')

/** A stable id from a name: letters, digits, `_`, `-`; starts with a letter. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const slug = withoutAccents(base).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z]+|-+$/g, '') || 'n'
  let id = slug
  for (let i = 2; taken.has(id); i++) id = `${slug}-${i}`
  return id
}

/** Gives every edge an id of its own: some files have none, agents repeat them. */
export function nameEdges(d: Diagram): void {
  const taken = new Set([...d.nodes.map((n) => n.id), ...d.edges.map((e) => e.id)])
  const used = new Set<string>()
  for (const e of d.edges) {
    if (!e.id.trim() || used.has(e.id)) {
      e.id = uniqueId(e.id.trim() || `${e.source}-${e.target}`, taken)
      taken.add(e.id)
    }
    used.add(e.id)
  }
}
