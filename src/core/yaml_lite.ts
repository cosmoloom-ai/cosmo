import { parseDocument } from 'yaml'

/** What a settings file in a repository holds; every plain value is text (`1`, `true` and dates too), an empty one null. */
export type Yaml = null | string | Yaml[] | { [key: string]: Yaml }

/**
 * Read a YAML document (`cosmo.yaml`). Anything wrong or unknown in it (a key given twice, a tag) makes the whole document
 * an error, with its line, so a half-understood file never configures anything.
 */
export function parse(source: string): Yaml {
  const doc = parseDocument(source, { schema: 'failsafe', customTags: ['null'], prettyErrors: true })
  const problem = doc.errors[0] ?? doc.warnings[0]
  if (problem) throw new Error(`line ${problem.linePos?.[0].line ?? 1}: ${problem.message.split(/ at line \d+/)[0]}`)
  return doc.toJS({ maxAliasCount: 100 }) as Yaml
}
