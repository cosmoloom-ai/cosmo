import { find, parse, publicCommands, shown, usageOf, type Command, type Group, type Help, type Section } from './command'
import type { Context } from './context'
import { MAIN, MORE, SECTIONS } from './table'

/** Where the descriptions start, and where lines end. */
const COLUMN = 37
const WIDTH = 120

const NOTES = `Exit codes: 0 ok, 1 failed (or Cosmo not running), 2 usage error. With --json, errors are
JSON on stderr: {"error":{"code":…,"message":…}}. \`cosmo help <command>\` and --help show one command.

\`wait\` and \`ask --wait\` return after COSMO_WAIT_SECS (set per agent, below its
shell-tool timeout) with "no message yet": call again, or end your turn; Cosmo
types new messages into your session as a new prompt.

ENVIRONMENT (set by Cosmo)
  COSMO_WORKSPACE  COSMO_RUN_ID  COSMO_ROLE  COSMO_PARENT  COSMO_WAIT_SECS
  terminals: COSMO_ENV=1  COSMO_WORKSPACE  COSMO_PANE_ID  COSMO_BIN_PATH  COSMO_SOCKET_PATH
  plugin hooks: COSMO_PLUGIN_ID  COSMO_PLUGIN_ROOT  COSMO_PLUGIN_CONFIG_DIR  COSMO_PLUGIN_STATE_DIR
                COSMO_PLUGIN_EVENT  COSMO_PLUGIN_EVENT_JSON  COSMO_BIN_PATH`

/** `cosmo help`: every command; `cosmo help terminal read`: that one. */
export function help(c: Context, words: string[]): void {
  if (words.length > 0) parse(find(SECTIONS, [...words, '--help']))
  c.say(`${overview()}\n\n${MORE.map(sectionText).join('\n\n')}`)
}

/** The answer to `--help`. */
export const helpText = ({ groups, command }: Help): string =>
  command ? `usage: ${commandText([...groups][0]!, command).trimStart()}\n` : `${[...groups].map(groupText).join('\n')}\n`

/** What `cosmo` alone prints. */
export const overview = (): string => ['cosmo — talk to the user and other agents in a Cosmo workspace', ...MAIN.map(sectionText), NOTES].join('\n\n')

const sectionText = ({ title, about, groups, after }: Section): string =>
  [about ? `${title} ${about}` : title, ...groups.map(groupText), ...(after ? [after.startsWith(' ') ? after : `\n${after}`] : [])].join('\n')

/** The lines of a group, or of one command. */
const groupText = (group: Group): string =>
  group.compact ? compactText(group) : publicCommands(group).map((command) => commandText(group, command)).join('\n')

function commandText(group: Group, command: Command): string {
  return withAbout(wrap(tokens(usageOf(group, command)), ' ', '  ', ' '.repeat(17)), command.about)
}

function compactText(group: Group): string {
  const start = `  cosmo ${shown(group.name)} `
  const commands = publicCommands(group).map((c) => [shown(c.name), c.usage].filter(Boolean).join(' '))
  return withAbout(wrap(commands, ' | ', start, ' '.repeat(start.length)), group.about)
}

/** `text` with its description beside it, or below when there is no room. */
function withAbout(text: string, about?: string): string {
  if (!about) return text
  const indent = ' '.repeat(COLUMN)
  const lines = wrap(about.split(' '), ' ', indent, indent)
  return text.length < COLUMN - 1 ? text.padEnd(COLUMN) + lines.slice(COLUMN) : `${text}\n${lines}`
}

/** `parts` in lines of at most `WIDTH`; a part longer than a line is broken between its own words. */
function wrap(parts: string[], joiner: string, first: string, indent: string): string {
  const lines: string[] = []
  for (const [i, part] of parts.entries()) {
    const text = i < parts.length - 1 ? part + joiner.trimEnd() : part
    const line = lines.at(-1)
    if (line && `${lines.length === 1 ? first : indent}${line} ${text}`.length <= WIDTH) lines[lines.length - 1] = `${line} ${text}`
    else if (indent.length + text.length <= WIDTH || !part.includes(' ')) lines.push(text)
    else lines.push(wrap(tokens(text), ' ', indent, `${indent}  `).slice(indent.length))
  }
  return lines.map((line, i) => (i === 0 ? first : indent) + line).join('\n')
}

/** The words of a usage; brackets stay whole: `[--limit N]`. */
const tokens = (usage: string): string[] => usage.match(/(\[[^\]]*\]\S*|\S+)( \|$)?/g) ?? []
