import { codeBoxes, type Difference, differences } from '../core/diagrams/drift'
import type { Diagram } from '../core/diagrams/model'
import { knowledge } from '../core/knowledge'
import { mapLimit } from '../core/util/async'
import { fileAt } from './code_links'

/**
 * Where the diagram and the code in `folder` differ, found without a model; null: none of its boxes names code. `indexed`: the user lets
 * Cosmo keep an index of the project. Without it only code that is gone is found.
 */
export async function driftOf(d: Diagram, folder: string, project: string, indexed: boolean): Promise<Difference[] | null> {
  const boxes = codeBoxes(d)
  if (boxes.length === 0) return null
  const named = boxes.flatMap(({ id, code }) => code.map((path) => ({ box: id, path })))
  const [found, links] = await Promise.all([
    mapLimit(named, 8, ({ path }) => fileAt(folder, path)),
    // A project too large to be read in time: what else is known counts.
    indexed ? knowledge.links(folder, project, boxes.map(({ code }) => code)).catch(() => null) : null
  ])
  return differences(d, named.filter((_, i) => found[i] === null), links)
}
