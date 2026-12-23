import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import { FileCache } from '../util/file_cache'
import { parse as parseYaml, type Yaml } from '../yaml_lite'

/** Where a skill comes from: Cosmo's own plugins, the workspace's `.cosmo/skills`, or the plugin `value`. */
export type SkillSource = { kind: 'built_in' } | { kind: 'workspace' } | { kind: 'plugin'; value: string }

/** A playbook for agents: Markdown with front matter (`name`, `description`), optionally with reference files next to it. */
export interface Skill {
  name: string
  description: string
  /** What it is for in a few words (`metadata.short-description`), for lists that go to an agent with every task. */
  short: string
  body: string
  source: SkillSource
  /** Shared reference files it uses (`references/<name>.md`; front matter `references: a, b`). */
  references: string[]
  /**
   * The folder it was read from (workspace and plugin skills). Its files are copied as they are, so nothing the author put there
   * (other front matter, `references/`, `scripts/`) is lost.
   */
  dir: string | null
}

/** Whether `name` may name a skill. Names become folders, so an empty one, `..` or one with a separator never passes. */
export const validName = (name: string): boolean => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n(?:([^]*?)\r?\n)?---[ \t]*(?:\r?\n([^]*))?$/

export const Skill = {
  /**
   * A skill from its `SKILL.md`. Front matter that is no valid YAML is read line by line: many hand-written files have an unquoted `: `
   * in their description. A name that cannot name a folder is ignored for `folder`, the name of the skill's folder.
   */
  parse(text: string, source: SkillSource, folder: string): Skill {
    const [, front = '', body = ''] = FRONT_MATTER.exec(text) ?? [null, '', text]
    const values = frontMatter(front)
    const name = plain(values.name)
    return {
      name: validName(name) ? name : folder,
      description: plain(values.description),
      short: shortened(values.metadata, plain(values.description)),
      body: body.trimStart(),
      source,
      references: listed(values.references),
      dir: null,
    }
  },

  toMarkdown: ({ name, description, body }: Skill): string => `---\nname: ${yamlScalar(name)}\ndescription: ${yamlScalar(description)}\n---\n\n${body.trim()}\n`,

  /** Where an agent finds it: from the workspace `root`, or the whole path of one that came with a plugin installed for every project. */
  pathHint({ name, source, dir }: Skill, root: string): string {
    if (source.kind === 'built_in' || dir === null) return `.cosmo/skills/${name}/SKILL.md`
    const file = path.join(dir, 'SKILL.md')
    const inside = path.relative(root, file)
    return inside.startsWith('..') || path.isAbsolute(inside) ? file : inside.replaceAll('\\', '/')
  },
}

/** `text`, a `SKILL.md`, with another name, description and body; its other front matter stays. */
export function rewritten(text: string, skill: Skill): string {
  const front = FRONT_MATTER.exec(text)?.[1]
  const doc = front === undefined ? null : parseDocument(front)
  if (!doc || doc.errors.length || !isMap(doc.contents)) return Skill.toMarkdown(skill)
  doc.set('name', skill.name)
  doc.set('description', skill.description)
  return `---\n${doc.toString({ lineWidth: 0 })}---\n\n${skill.body.trim()}\n`
}

// ---- front matter -----------------------------------------------------------------

function frontMatter(front: string): Record<string, Yaml> {
  try {
    const value = parseYaml(front)
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value
  } catch {
    // Read by line below.
  }
  const values: Record<string, Yaml> = {}
  for (const [, key, value] of front.matchAll(/^(name|description|references)[ \t]*:(.*(?:\n[ \t]+.*)*)/gm)) values[key!] = unquoted(value!)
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

const LONGEST_SHORT = 120
/** The author's short description, or the start of the long one. */
function shortened(metadata: Yaml | undefined, description: string): string {
  const own = typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata) ? plain(metadata['short-description']) : ''
  const text = (own || description.split(/\.\s/)[0]!.replace(/\.$/, '')).replace(/\s+/g, ' ')
  return text.length <= LONGEST_SHORT ? text : `${text.slice(0, LONGEST_SHORT).replace(/\s+\S*$/, '')}…`
}

const plain = (value: Yaml | undefined): string => (typeof value === 'string' ? value.trim() : '')
const listed = (value: Yaml | undefined): string[] => (Array.isArray(value) ? value : plain(value).split(',')).map(plain).filter(Boolean)

/** A value every YAML reader reads back as this text: as it is when that is safe, else in double quotes. */
function yamlScalar(value: string): string {
  const special =
    !value ||
    value !== value.trim() ||
    /^[-?:,[\]{}#&*!|>'"%@`]|: | #|:$|\p{Cc}/u.test(value) ||
    /^(?:true|false|yes|no|on|off|null|~|[+-]?\.?(?:inf|infinity|nan)|\d{4}-\d\d?-\d\d?.*)$/i.test(value) ||
    !Number.isNaN(Number(value))
  return special ? JSON.stringify(value) : value
}

// ---- folders ----------------------------------------------------------------------

const texts = new FileCache<string | null>((file) => readFileSync(file, 'utf8'), null)

/** The skills in the folders of `dir`, by name. */
export function readDirSkills(dir: string, source: SkillSource): Skill[] {
  return folders(dir)
    .flatMap((name) => {
      const folder = path.join(dir, name)
      const text = readSkill(folder)
      return text === null ? [] : [{ ...Skill.parse(text, source, name), dir: folder }]
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

function folders(dir: string): string[] {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function readSkill(folder: string): string | null {
  try {
    return texts.get(path.join(folder, 'SKILL.md'))
  } catch {
    return null
  }
}
