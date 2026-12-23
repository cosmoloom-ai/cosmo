import type { Op, Section } from './doc'
import { get, strings, text, yes } from './value'

/** Sections by their title, in the order they came. */
export class Sections {
  private readonly all = new Map<string, Section>()

  at(title: string, description = ''): Section {
    let section = this.all.get(title)
    if (!section) this.all.set(title, (section = { title, description, ops: [] }))
    return section
  }

  /** Those with operations. */
  used(): Section[] {
    return [...this.all.values()].filter((s) => s.ops.length)
  }
}

/** What operations of both kinds say the same way. */
export const operation = (op: unknown): Op => ({
  method: '',
  path: '',
  id: text(op, 'operationId'),
  summary: text(op, 'summary') || text(op, 'title'),
  description: text(op, 'description'),
  deprecated: yes(get(op, 'deprecated')),
  params: [],
  request: [],
  responses: [],
  messages: [],
  requirements: strings(get(op, 'x-cosmo-requirements')),
  diagrams: strings(get(op, 'x-cosmo-diagram')),
  code: strings(get(op, 'x-cosmo-code')),
})
