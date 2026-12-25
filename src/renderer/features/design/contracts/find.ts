import type { Doc, Op } from '../../../../shared/contracts'

/** One row at the left: a title, an operation or a schema. */
export type Entry = { kind: 'title'; key: string; label: string } | { kind: 'op'; key: string; op: Op } | { kind: 'schema'; key: string; at: number; label: string }

export const opKey = ({ method, path }: Op): string => `${method} ${path}`

export const entryKey = (op: Op, section: number, n: number): string => `${section} ${n} ${opKey(op)}`

/** What the list shows for these words; sections without a hit are left out. */
export function entriesOf(doc: Doc, query: string, schemas: string): Entry[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const has = (text: string): boolean => words.every((word) => text.toLocaleLowerCase().includes(word))
  const sections = doc.sections.flatMap(({ title, ops }, at): Entry[] => {
    const found = ops.map((op, n) => [op, n] as const).filter(([op]) => has(`${op.method} ${op.path} ${op.id} ${op.summary} ${op.way ?? ''} ${title} ${op.messages.flatMap(({ packet }) => packet?.fields.map(({ name }) => name) ?? []).join(' ')}`))
    return found.length ? [...(title ? [{ kind: 'title', key: `title ${at}`, label: title } as const] : []), ...found.map(([op, n]): Entry => ({ kind: 'op', key: entryKey(op, at, n), op }))] : []
  })
  const shared = doc.schemas.flatMap(({ title }, at): Entry[] => (has(title) ? [{ kind: 'schema', key: `schema ${title}`, at, label: title }] : []))
  return [...sections, ...(shared.length ? [{ kind: 'title', key: 'schemas', label: schemas } as const, ...shared] : [])]
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The line (from 1) an operation or a schema starts at in the source; null when it cannot be told. */
export function lineOf(source: string, entry: Entry): number | null {
  const lines = source.split('\n')
  const key = (name: string): RegExp => new RegExp(`^\\s*(["']?)${escape(name)}\\1\\s*:`)
  if (entry.kind === 'schema') {
    const from = Math.max(0, lines.findIndex((line) => /^\s*["']?(schemas|messages|definitions|types)["']?\s*:/.test(line)))
    const at = lines.findIndex((line, n) => n >= from && key(entry.label).test(line))
    return at < 0 ? null : at + 1
  }
  if (entry.kind === 'title') return null
  const { id, path, method } = entry.op
  const at = lines.findIndex((line) => key(path).test(line))
  if (at >= 0) {
    const indent = /^\s*/.exec(lines[at]!)![0].length
    for (let n = at + 1; n < lines.length; n++) {
      if (lines[n]!.trim() && /^\s*/.exec(lines[n]!)![0].length <= indent) break
      if (key(method.toLowerCase()).test(lines[n]!)) return n + 1
    }
    return at + 1
  }
  const named = id ? lines.findIndex((line) => key(id).test(line) || new RegExp(`operationId["']?\\s*:\\s*["']?${escape(id)}\\b`).test(line)) : -1
  return named < 0 ? null : named + 1
}
