import type { Context } from './context'

/** What the kinds of flags give a handler. */
interface Kinds {
  switch: boolean
  text: string | null
  /** May be given more than once. */
  list: string[]
  /** A whole number, zero or more. */
  count: number | null
  integer: number | null
  number: number | null
}

export type Flags = Record<string, keyof Kinds>

/** The parsed command line: words, and every flag under its name (`--detail-file` is `detailFile`). */
export type Args<F extends Flags> = { words: string[]; /** What follows `--`, for commands with `tail`. */ tail: string[] } & { [K in keyof F]: Kinds[F[K]] }

export interface Command<F extends Flags = Flags> {
  /** The words after the group's name: `add`, `rm|remove` (either), `action list`, `[list]` (may be left out). */
  name: string
  /** What follows the name: `<id> [--limit N]`. */
  usage?: string
  about?: string
  /** How many words it takes: exactly, or from … to. None when left out. */
  takes?: number | [number, number]
  /** This word starts a free text: after it, flags the command does not know belong to the text. */
  text?: number
  /** What follows the first word is passed on as it is. */
  raw?: boolean
  /** Words after `--` are kept apart. */
  tail?: boolean
  flags?: F
  /** Other spellings: `{ '--label': 'name', '-y': 'yes' }`. */
  also?: Record<string, keyof F & string>
  /** Not in the help: Cosmo itself runs it. */
  internal?: boolean
  run(c: Context, args: Args<F>): Promise<void> | void
}

export interface Group {
  /** `terminal|terminals`; empty for commands of their own (`cosmo ask`). */
  name: string
  about?: string
  /** One paragraph in the help instead of a line for each command. */
  compact?: boolean
  commands: Command[]
}

export interface Section {
  title: string
  about?: string
  groups: Group[]
  after?: string
}

export const MANY = Infinity

/** Lets the handler see the types of its flags. */
export const command = <const F extends Flags = Record<never, never>>(spec: Command<F>): Command => spec as unknown as Command

/** The command line is wrong: exit code 2. Without a message the usage of the command is shown. */
export class Usage extends Error {}

const names = (word: string): string[] => word.replace(/[[\]]/g, '').split('|')

/** `rm|remove` is shown as `rm`. */
export const shown = (name: string): string =>
  name
    .split(' ')
    .map((word) => names(word)[0])
    .join(' ')

export const usageOf = (group: Group, command: Command): string => ['cosmo', shown(group.name), shown(command.name), command.usage].filter(Boolean).join(' ')

export const publicCommands = (group: Group): Command[] => group.commands.filter((c) => !c.internal)

/** A word on the way to a command: `cosmo`, `cosmo plugin`, `cosmo plugin action`. */
interface Node {
  command?: Command
  /** The groups with commands below it (`workspace` is in two sections). */
  groups: Set<Group>
  next: Map<string, Node>
}

function tree(sections: Section[]): Node {
  const root: Node = { groups: new Set(), next: new Map() }
  for (const group of sections.flatMap((s) => s.groups)) {
    for (const command of group.commands) {
      let node = root
      for (const word of [group.name, ...command.name.split(' ')].filter(Boolean)) {
        if (word.startsWith('[')) node.command = command
        const child = names(word).map((name) => node.next.get(name)).find(Boolean) ?? { groups: new Set(), next: new Map() }
        child.groups.add(group)
        for (const name of names(word)) node.next.set(name, child)
        node = child
      }
      node.command = command
    }
  }
  return root
}

/** `usage: cosmo repo list | add <path> | show [path]` */
const groupUsage = (groups: Set<Group>): string => {
  const [first] = groups
  const commands = [...groups].flatMap(publicCommands).map((c) => [shown(c.name), c.usage].filter(Boolean).join(' '))
  return `usage: cosmo ${shown(first!.name)} ${commands.join(' | ')}`
}

/** `value`, which must be one of `values`. */
export function choice<T extends string>(flag: string, value: string, values: readonly T[]): T {
  const found = values.find((v) => v === value)
  if (found === undefined) throw new Usage(`invalid ${flag} \`${value}\`: use ${values.join(', ')}`)
  return found
}

export interface Found {
  command: Command
  group: Group
  args: string[]
}

/** The command `argv` names. */
export function find(sections: Section[], argv: string[]): Found {
  let node = tree(sections)
  let at = 0
  for (let next = node.next.get(argv[0] ?? ''); next; next = node.next.get(argv[at] ?? '')) {
    node = next
    at++
  }
  const word = argv[at]
  if (at === 0) throw new Usage(`unknown command \`${word}\`. Run \`cosmo help\`.`)
  const { command } = node
  if (node.next.size > 0 && (isHelp(word) || word === 'help')) throw new Help(node.groups)
  // `cosmo repo lst` is a mistyped command, not a word for `cosmo repo list`.
  const mistyped = node.next.size > 0 && word !== undefined && !word.startsWith('-') && (!command || limits(command.takes)[1] === 0)
  if (mistyped) throw new Usage(`unknown command \`cosmo ${argv.slice(0, at + 1).join(' ')}\`\n${groupUsage(node.groups)}`)
  if (!command) throw new Usage(groupUsage(node.groups))
  return { command, group: [...node.groups].find((g) => g.commands.includes(command))!, args: argv.slice(at) }
}

const isHelp = (word?: string): boolean => word === '--help' || word === '-h'

/** `--help` was asked for, about a command or about all of some groups. */
export class Help extends Error {
  constructor(
    readonly groups: Iterable<Group>,
    readonly command?: Command
  ) {
    super()
  }
}

const limits = (takes: Command['takes'] = 0): [number, number] => (typeof takes === 'number' ? [takes, takes] : takes)

/** `--name`, `--name=value` or `-n`; not a text that starts with dashes. */
const FLAG = /^(--[a-z][\w-]*(=.*)?|-[a-z])$/is

const spelled = (name: string): string => `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`

/** Reads the words and flags `command` takes. */
export function parse({ command, group, args }: Found): Args<Flags> {
  const flags = command.flags ?? {}
  const spellings = new Map(Object.keys(flags).map((name) => [spelled(name), name]))
  for (const [spelling, name] of Object.entries(command.also ?? {})) spellings.set(spelling, name)
  const words: string[] = []
  let tail: string[] = []
  const values: Record<string, unknown> = {}
  for (const [name, kind] of Object.entries(flags)) values[name] = kind === 'switch' ? false : kind === 'list' ? [] : null

  const inText = (): boolean => command.text !== undefined && words.length > command.text
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (command.raw && words.length > 0) {
      words.push(...args.slice(i))
      break
    }
    if (arg === '--') {
      if (command.tail) tail = args.slice(i + 1)
      // Inside a text (`npm test -- --watch`) the dashes belong to it.
      else words.push(...args.slice(inText() ? i : i + 1))
      break
    }
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1
    const spelling = equals < 0 ? arg : arg.slice(0, equals)
    const name = spellings.get(spelling)
    if (name !== undefined) {
      const kind = flags[name]!
      if (kind === 'switch') {
        if (equals >= 0) throw new Usage(`\`${spelling}\` takes no value`)
        values[name] = true
        continue
      }
      const value = equals < 0 ? args[++i] : arg.slice(equals + 1)
      if (value === undefined) throw new Usage(`\`${spelling}\` needs a value`)
      if (kind === 'list') (values[name] as string[]).push(value)
      else values[name] = kind === 'text' ? value : numberOf(spelling, kind, value)
      continue
    }
    const off = arg.startsWith('--no-') ? spellings.get(`--${arg.slice(5)}`) : undefined
    if (off !== undefined && flags[off] === 'switch') {
      values[off] = false
      continue
    }
    if (isHelp(arg) && !inText()) throw new Help([group], command)
    if (FLAG.test(arg) && !inText()) {
      const hint = command.text === undefined ? '' : ' (write `--` before a text that starts with dashes)'
      throw new Usage(`unknown flag \`${spelling}\`${hint}\nusage: ${usageOf(group, command)}`)
    }
    words.push(arg)
  }
  const [least, most] = limits(command.takes)
  if (words.length < least) throw new Usage(`usage: ${usageOf(group, command)}`)
  if (words.length > most) throw new Usage(`unexpected argument \`${words[most]}\`\nusage: ${usageOf(group, command)}`)
  return { words, tail, ...values } as Args<Flags>
}

function numberOf(flag: string, kind: 'count' | 'integer' | 'number', text: string): number {
  const form = { count: /^\d+$/, integer: /^[+-]?\d+$/, number: /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i }[kind]
  if (!form.test(text)) throw new Usage(`invalid ${flag}: ${text} (${kind === 'number' ? 'a number' : 'a whole number'})`)
  return Number(text)
}
