import { parse as parseYaml, type Yaml } from '../yaml_lite'

/** What the head of a command's or skill's Markdown file says of it, and the text below. */
export interface Described {
  name: string
  description: string
  body: string
}

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n(?:([^]*?)\r?\n)?---[ \t]*(?:\r?\n([^]*))?$/

/** Front matter that is no valid YAML is read line by line: many hand-written files have an unquoted `: ` in their description. */
export function readFrontMatter(text: string): Described {
  const [, front = '', body = ''] = FRONT_MATTER.exec(text) ?? [null, '', text]
  const values = valuesIn(front)
  return { name: plain(values.name), description: plain(values.description), body: body.trimStart() }
}

function valuesIn(front: string): Record<string, Yaml> {
  try {
    const value = parseYaml(front)
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value
  } catch {
    // Read by line below.
  }
  const values: Record<string, Yaml> = {}
  for (const [, key, value] of front.matchAll(/^(name|description)[ \t]*:(.*(?:\n[ \t]+.*)*)/gm)) values[key!] = unquoted(value!)
  return values
}

function unquoted(value: string): string {
  const text = value.replace(/^\s*[>|][+-]?\s*\n/, '').replace(/\s+/g, ' ').trim()
  if (!/^(["']).*\1$/.test(text)) return text
  try {
    return plain(parseYaml(text))
  } catch {
    return text.slice(1, -1)
  }
}

const plain = (value: Yaml | undefined): string => (typeof value === 'string' ? value.trim() : '')
