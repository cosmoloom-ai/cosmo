import fsp from 'node:fs/promises'
import path from 'node:path'
import * as home from '../home'
import { t } from '../i18n'
import type { AgentKind } from '../providers'
import { mapLimit } from '../util/async'
import { configDir } from './claude'
import { MAX_DESCRIPTION, slashCommand, type SlashItem } from './composer_text'
import { readFrontMatter } from './front_matter'
import { agentHome, namesIn } from './locate'
import { clip } from './types'

export * from './composer_text'

/** Where agents keep commands and skills. */
export interface Places {
  home: string
  /** The session's folder. */
  cwd: string
  claude: string
  codex: string
}

export const Places = {
  user: (cwd: string): Places => ({ home: home.dir(), cwd, claude: configDir(), codex: agentHome(null, 'CODEX_HOME', '.codex') })
}

/** The commands of a connected agent: those it told of (`told`), where it does. */
export interface Connected {
  told: readonly SlashItem[] | null
}

/** All that `/` offers for `agent`: its commands and the chat's own, then its skills. `connected`: it is not in its terminal. */
export async function slashItems(agent: AgentKind, { home, cwd, claude, codex }: Places, connected: Connected | null = null): Promise<SlashItem[]> {
  const rows = new Map<string, SlashItem>()
  // The same name again is hidden behind the first: the project's before the user's.
  const add = (items: readonly SlashItem[]): void => {
    for (const item of items) if (!rows.has(`${item.kind} ${item.name}`)) rows.set(`${item.kind} ${item.name}`, item)
  }
  if (connected?.told) add(connected.told)
  else {
    if (agent === 'claude_code') {
      add(await commandsIn(path.join(cwd, '.claude', 'commands'), '', 3))
      add(await commandsIn(path.join(claude, 'commands'), '', 3))
    } else if (agent === 'codex' && !connected) {
      add(await commandsIn(path.join(codex, 'prompts'), 'prompts:', 0))
    }
    const names = BUILT_IN[agent] ?? []
    add(names.filter((name) => !connected || EVERYWHERE.has(name)).map((name) => slashCommand(name, t(`slash.${agent}.${name}`))))
  }
  for (const [name, asks] of CHAT_COMMANDS) {
    rows.delete(`command ${name}`)
    add([slashCommand(name, t(`slash.chat.${name}`), asks && t('slash.question'))])
  }
  if (agent === 'claude_code' && !connected?.told) {
    for (const dir of [path.join(cwd, '.claude'), claude]) add(await skillsIn(dir, '/'))
  } else if (agent === 'codex') {
    for (const dir of [path.join(cwd, '.agents'), codex, path.join(home, '.agents')]) add(await skillsIn(dir, '$'))
  }
  return [...rows.values()]
}

/** Commands of an agent's own terminal; `slash.<agent>.<name>` is what each does. */
const BUILT_IN: Partial<Record<AgentKind, string[]>> = {
  claude_code: ['clear', 'compact', 'context', 'cost', 'init', 'memory', 'model', 'mcp', 'agents', 'review', 'permissions', 'status', 'help'],
  codex: ['model', 'approvals', 'review', 'new', 'init', 'compact', 'diff', 'mention', 'status', 'mcp']
}

/** Those that need no terminal. */
const EVERYWHERE = new Set(['compact', 'context', 'init'])

/** Commands Cosmo runs itself, in place of an agent's of the same name (`parseCommand` in `fork.ts`). */
const CHAT_COMMANDS: [name: string, asks?: true][] = [['fork'], ['btw', true], ['side', true], ['exit']]

/** The commands in the Markdown files of `dir`, `depth` folders down; one in a folder is `folder:name`. */
async function commandsIn(dir: string, prefix: string, depth: number): Promise<SlashItem[]> {
  const found = await mapLimit((await namesIn(dir)).sort(), 8, async (entry): Promise<SlashItem[]> => {
    const file = path.join(dir, entry)
    if (!entry.endsWith('.md')) return depth > 0 ? commandsIn(file, `${prefix}${entry}:`, depth - 1) : []
    const text = await readText(file)
    return text === null ? [] : [described(`${prefix}${entry.slice(0, -3)}`, text)]
  })
  return found.flat()
}

function described(name: string, text: string): SlashItem {
  const { description, body } = readFrontMatter(text)
  const heading = /^#*[ \t]*(\S.*)$/m.exec(body)?.[1]?.trim() ?? ''
  // By line: `[file]` would be a list to YAML.
  const hint = /^---[^]*?\nargument-hint[ \t]*:[ \t]*(.*)[^]*?\n---/.exec(text)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2') ?? ''
  return slashCommand(name, description || heading, hint)
}

/** The skills in `<dir>/skills/<name>/SKILL.md`; `sign` is what the agent wants before a skill's name. */
async function skillsIn(dir: string, sign: '/' | '$'): Promise<SlashItem[]> {
  const folders = (await namesIn(path.join(dir, 'skills'))).sort()
  const found = await mapLimit(folders, 8, async (folder): Promise<SlashItem[]> => {
    const text = await readText(path.join(dir, 'skills', folder, 'SKILL.md'))
    if (text === null) return []
    const { name: own, description } = readFrontMatter(text)
    const name = VALID_NAME.test(own) ? own : folder
    return [{ kind: 'skill', name, description: clip(description, MAX_DESCRIPTION), hint: '', insert: `${sign}${name}` }]
  })
  return found.flat()
}

/** Names are folders, so an empty one, `..` or one with a separator never passes. */
const VALID_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

const readText = (file: string): Promise<string | null> => fsp.readFile(file, 'utf8').catch(() => null)
