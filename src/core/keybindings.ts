import fs from 'node:fs'
import { join } from 'node:path'
import { type Chord, chordToFile, parseChord } from '../shared/chord'
import { configDir } from './config/dir'
import { replaceFile, withLock } from './store'
import { decodeUtf8, readIfThere } from './store/files'
import type { Fields } from './util/fields'
import { removeWhere } from './util/lists'
import { reason } from './util/paths'

/**
 * The user's shortcuts, in `keybindings.json` in Cosmo's settings folder:
 *
 *     { "version": 1,
 *       "keybindings": { "app.palette": ["Mod+P"], "app.theme": null, "plugin:example.layout.apply": "Ctrl+Alt+L" },
 *       "platforms": { "darwin": {}, "linux": {}, "win32": {} },
 *       "commands": [{ "key": "Ctrl+Alt+T", "command": "npm test", "description": "Tests", "type": "pane" }] }
 *
 * An action has a chord, a list of them, or null for none; one that is not there keeps its default. The section of this
 * platform goes over `keybindings`. A command of the user's runs in a new terminal (`pane`), on its own in the workspace
 * folder (`shell`), or is an action of a plugin (`plugin_action`), which can also be bound by its name in `keybindings`.
 *
 * What is wrong in the file is told and left out; a file that cannot be read means the defaults, and is never written over.
 */
export interface Overrides {
  /** The chords of each action the file names; an empty list: it has none. */
  chords: Record<string, Chord[]>
  commands: CustomCommand[]
  diagnostics: Diagnostic[]
}

export interface CustomCommand {
  chord: Chord
  /** A command line, or for a plugin action its `plugin.id.action`. */
  command: string
  description: string
  /** Runs in a new terminal, not on its own. */
  in_terminal: boolean
  plugin_action: boolean
}

/** A problem in the file, for the settings to show. */
export interface Diagnostic {
  severity: 'warning' | 'error'
  message: string
}

export const FILE = 'keybindings.json'
const PLUGIN = 'plugin:'
/** Of the platforms an app of ours runs on; every other Unix reads the Linux one. */
const PLATFORM = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux'

export const path = (): string => join(configDir(), FILE)

/** The file as it is now. `known` says whether there is an action of a name. */
export function load(known: (action: string) => boolean): Overrides {
  try {
    const bytes = readIfThere(path())
    return bytes ? parseDocument(textOf(bytes), known) : new Reading(known).result
  } catch (e) {
    return failed(reason(e))
  }
}

const failed = (message: string): Overrides => ({ chords: {}, commands: [], diagnostics: [{ severity: 'error', message }] })

export function parseDocument(text: string, known: (action: string) => boolean): Overrides {
  let doc: Fields
  try {
    doc = documentIn(text)
  } catch (e) {
    return failed(`${reason(e)}; the default shortcuts are used`)
  }
  const reading = new Reading(known)
  reading.section(doc.keybindings, 'keybindings')
  if (isObject(doc.platforms)) reading.section(doc.platforms[PLATFORM], `platforms.${PLATFORM}`)
  else if (doc.platforms !== undefined) reading.error('`platforms` must be an object')
  if (Array.isArray(doc.commands)) doc.commands.forEach((command, i) => reading.command(command, i))
  else if (doc.commands !== undefined) reading.error('`commands` must be a list')
  return reading.result
}

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The text of the file without the byte-order mark Windows' editors put before it. */
function textOf(bytes: Buffer): string {
  const text = decodeUtf8(bytes)
  if (text === null) throw new Error(`${FILE} is not UTF-8 text`)
  return text.replace(/^\uFEFF/, '')
}

function documentIn(text: string): Fields {
  if (!text.trim()) return {}
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (e) {
    throw new Error(`${FILE} is not valid JSON (${reason(e)})`, { cause: e })
  }
  if (!isObject(doc)) throw new Error(`${FILE} must hold a JSON object`)
  return doc
}

/** Takes the parts of the document in, one after the other. */
class Reading {
  readonly result: Overrides = { chords: {}, commands: [], diagnostics: [] }

  constructor(private readonly known: (action: string) => boolean) {}

  error(message: string): void {
    this.result.diagnostics.push({ severity: 'error', message })
  }

  section(value: unknown, name: string): void {
    if (value === undefined) return
    if (!isObject(value)) return this.error(`\`${name}\` must be an object`)
    for (const [action, keys] of Object.entries(value)) {
      const plugin = action.startsWith(PLUGIN) ? action.slice(PLUGIN.length).trim() : ''
      if (!plugin && !this.known(action)) {
        this.result.diagnostics.push({ severity: 'warning', message: `unknown action \`${action}\` in \`${name}\`` })
        continue
      }
      const chords = this.chords(keys, action)
      if (!chords) continue
      if (plugin) this.bindPlugin(plugin, chords)
      else this.result.chords[action] = chords
    }
  }

  /** The chords of an action; null when it keeps what it has. */
  private chords(keys: unknown, action: string): Chord[] | null {
    const texts: unknown[] = keys === null || keys === false ? [] : Array.isArray(keys) ? keys : [keys]
    if (!texts.every((text) => typeof text === 'string')) {
      this.error(`\`${action}\`: use a shortcut, a list of shortcuts or null`)
      return null
    }
    const chords = new Map<string, Chord>()
    for (const text of texts) {
      try {
        const chord = parseChord(text)
        chords.set(chordToFile(chord), chord)
      } catch (e) {
        this.error(`\`${action}\`: ${reason(e)}; shortcut ignored`)
      }
    }
    return texts.length > 0 && chords.size === 0 ? null : [...chords.values()]
  }

  /** Like for an action of the app, the last section that names it wins. */
  private bindPlugin(command: string, chords: Chord[]): void {
    removeWhere(this.result.commands, (c) => c.plugin_action && c.command === command)
    this.result.commands.push(...chords.map((chord) => ({ chord, command, description: command, in_terminal: false, plugin_action: true })))
  }

  command(value: unknown, i: number): void {
    const { key, command: given, description, type }: Fields = isObject(value) ? value : {}
    const text = typeof given === 'string' ? given.trim() : ''
    if (!text) return this.error(`commands[${i}] has no command`)
    const plugin_action = type === 'plugin_action' || text.startsWith(PLUGIN)
    const command = plugin_action && text.startsWith(PLUGIN) ? text.slice(PLUGIN.length).trim() : text
    try {
      const chord = parseChord(typeof key === 'string' ? key : '')
      const in_terminal = !plugin_action && type !== 'shell'
      this.result.commands.push({ chord, command, description: typeof description === 'string' ? description : command, in_terminal, plugin_action })
    } catch (e) {
      this.error(`commands[${i}]: ${reason(e)}`)
    }
  }
}

/**
 * Bind an action to exactly these chords (an empty list: to none), or with null give it its default back. A line of this
 * platform for the action goes, so that what the settings show is what applies.
 */
export function set(action: string, chords: readonly Chord[] | null): void {
  edit((doc) => {
    const section = (doc.keybindings ??= {})
    if (!isObject(section)) throw new Error('`keybindings` must be an object; fix it first')
    if (chords === null) delete section[action]
    else section[action] = chords.length > 0 ? chords.map(chordToFile) : null
    const own = isObject(doc.platforms) ? doc.platforms[PLATFORM] : null
    if (isObject(own)) delete own[action]
  })
}

/**
 * Puts `next` in the place of one of the user's own commands: without `before` it is added, without `next` the old one goes.
 * One that is bound by its name in `keybindings` (a plugin's action) is taken out there and added as a command.
 */
export function setCommand(before: CustomCommand | null, next: CustomCommand | null): void {
  edit((doc) => {
    const commands = (doc.commands ??= [])
    if (!Array.isArray(commands)) throw new Error('`commands` must be a list; fix it first')
    const at = before ? commands.findIndex((raw) => isCommandLine(raw, before)) : -1
    const added = next ? [commandLine(next)] : []
    if (at >= 0) commands.splice(at, 1, ...added)
    else {
      if (before?.plugin_action) unbindPlugin(doc, before)
      commands.push(...added)
    }
  })
}

const commandLine = ({ chord, command, description, in_terminal, plugin_action }: CustomCommand): Fields => ({
  key: chordToFile(chord), command, ...(description && description !== command && { description }), type: plugin_action ? 'plugin_action' : in_terminal ? 'pane' : 'shell'
})

/** Is this entry of `commands` the command? */
function isCommandLine(raw: unknown, wanted: CustomCommand): boolean {
  const reading = new Reading(() => false)
  reading.command(raw, 0)
  const [found] = reading.result.commands
  return found !== undefined && found.command === wanted.command && chordToFile(found.chord) === chordToFile(wanted.chord)
}

function unbindPlugin(doc: Fields, { command, chord }: CustomCommand): void {
  const own = isObject(doc.platforms) ? doc.platforms[PLATFORM] : null
  for (const section of [doc.keybindings, own]) {
    if (!isObject(section)) continue
    for (const [action, keys] of Object.entries(section)) {
      if (action.replace(PLUGIN, '').trim() !== command || !action.startsWith(PLUGIN)) continue
      const left = [keys].flat().filter((key) => typeof key === 'string' && chordToFile(parseChord(key)) !== chordToFile(chord))
      if (left.length) section[action] = left
      else delete section[action]
    }
  }
}

function edit(change: (doc: Fields) => void): void {
  const file = path()
  withLock(file, () => {
    const before = readIfThere(file)
    let doc: Fields
    try {
      doc = before ? documentIn(textOf(before)) : {}
    } catch (e) {
      throw new Error(`${reason(e)}; fix it first`, { cause: e })
    }
    change(doc)
    write(file, doc, before)
  })
}

function write(file: string, doc: Fields, before: Buffer | null): void {
  doc.version ??= 1
  if (!replaceFile(file, `${JSON.stringify(doc, null, 2)}\n`, before)) throw new Error(`${FILE} was changed meanwhile; try again`)
}

/** Every shortcut back to its default; the user's own commands stay. The old file is kept: returns its path, null when there was none. */
export function resetAll(): string | null {
  const file = path()
  return withLock(file, () => {
    const before = readIfThere(file)
    if (!before) return null
    const backup = `${file}.bak`
    fs.writeFileSync(backup, before)
    let doc: Fields = {}
    try {
      doc = documentIn(textOf(before))
    } catch {
      // The copy has it.
    }
    delete doc.keybindings
    delete doc.platforms
    write(file, doc, before)
    return backup
  })
}
