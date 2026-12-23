import fs from 'node:fs/promises'
import path from 'node:path'
import * as home from '../home'
import { NamedTheme } from '../term_themes'
import { fields } from '../util/fields'
import { parse } from '../yaml_lite'
import { walk } from '../util/walk'

/** Themes from other terminals: a Ghostty config (with its font and cursor) and Warp's theme files. */

const blank = (name: string): NamedTheme => ({ name, fg: '', bg: '', cursor: '', selection: '', palette: Array<string>(16).fill('') })
const usable = (theme: NamedTheme): NamedTheme | null => (theme.bg && theme.fg ? theme : null)
const color = (value: unknown): string => NamedTheme.rgb(String(value ?? '').replaceAll(/^["']|["']$/g, '')) ?? ''
const readText = (file: string): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)

/** A folder of the user's that `variable` moves. */
const userFolder = (variable: string, fallback: string): string => (!home.isRedirected() && process.env[variable]) || fallback

export interface GhosttyImport {
  theme: NamedTheme | null
  font_family: string | null
  font_size: number | null
  /** `block`, `bar` or `underline`. */
  cursor_style: string | null
}

/** The folders Ghostty reads its config from, in its order. */
function ghosttyFolders(): string[] {
  const config = path.join(home.dir(), '.config')
  if (process.platform === 'win32') {
    return [userFolder('XDG_CONFIG_HOME', home.localAppData() ?? config), ...[home.appData() ?? []].flat()].map((dir) => path.join(dir, 'ghostty'))
  }
  const folders = [path.join(userFolder('XDG_CONFIG_HOME', config), 'ghostty')]
  if (process.platform === 'darwin') folders.push(path.join(home.dir(), 'Library/Application Support/com.mitchellh.ghostty'))
  return folders
}

/** The folders Ghostty itself brings its themes in. */
function ghosttyThemes(): string[] {
  const own = process.env.GHOSTTY_RESOURCES_DIR ? [path.join(process.env.GHOSTTY_RESOURCES_DIR, 'themes')] : []
  if (process.platform === 'darwin') own.push('/Applications/Ghostty.app/Contents/Resources/ghostty/themes')
  else if (process.platform !== 'win32') own.push('/usr/share/ghostty/themes', '/usr/local/share/ghostty/themes')
  return own
}

/** The user's Ghostty config; null: there is none. */
export async function importGhostty(): Promise<GhosttyImport | null> {
  const folders = ghosttyFolders()
  const texts = await Promise.all(folders.flatMap((dir) => ['config', 'config.ghostty'].map((name) => readText(path.join(dir, name)))))
  const found = texts.filter((text) => text !== null)
  return found.length ? parseGhostty(found.join('\n'), 'Ghostty', [...folders.map((dir) => path.join(dir, 'themes')).reverse(), ...ghosttyThemes()]) : null
}

/** A Ghostty config's `key = value` lines. */
function settings(text: string): [string, string][] {
  return text.split(/\r?\n/).flatMap((line) => {
    const pair = /^\s*([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line)
    return pair ? [[pair[1]!, pair[2]!] as [string, string]] : []
  })
}

function applyGhostty(text: string, theme: NamedTheme): void {
  const keys = { background: 'bg', foreground: 'fg', 'cursor-color': 'cursor', 'selection-background': 'selection' } as const
  for (const [key, value] of settings(text)) {
    if (key in keys) theme[keys[key as keyof typeof keys]] = color(value)
    const entry = key === 'palette' ? /^(\d+)\s*=\s*(.+)$/.exec(value) : null
    if (entry && Number(entry[1]) < 16 && color(entry[2])) theme.palette[Number(entry[1])] = color(entry[2])
  }
}

/**
 * Read a Ghostty config. `theme = name` (of `light:a,dark:b` the dark one) is looked up in `themeDirs`; the config's own
 * colours go over it.
 */
export async function parseGhostty(text: string, name: string, themeDirs: string[]): Promise<GhosttyImport> {
  const all = settings(text).map(([key, value]) => [key, value.replaceAll(/^"|"$/g, '')] as const)
  const last = (key: string): string | null => all.findLast(([k, value]) => k === key && value)?.[1] ?? null
  const theme = blank(name)
  const choices = last('theme')?.split(',').map((choice) => choice.trim()) ?? []
  const chosen = (choices.find((choice) => choice.startsWith('dark:')) ?? choices[0])?.replace(/^(?:dark|light):/, '').trim()
  if (chosen) {
    for (const file of path.isAbsolute(chosen) ? [chosen] : themeDirs.map((dir) => path.join(dir, chosen))) {
      const colors = await readText(file)
      if (colors === null) continue
      applyGhostty(colors, theme)
      theme.name = `${name} (${path.basename(chosen)})`
      break
    }
  }
  applyGhostty(text, theme)
  return {
    theme: usable(theme),
    // The first is the main font, the others stand in for characters it lacks.
    font_family: all.find(([key, value]) => key === 'font-family' && value)?.[1] ?? null,
    font_size: Number(last('font-size')) || null,
    cursor_style: last('cursor-style')?.replace(/_hollow$/, '') ?? null
  }
}

/** Every theme in Warp's folders and in the folders in them. */
export async function importWarp(): Promise<NamedTheme[]> {
  const data = userFolder('XDG_DATA_HOME', path.join(home.dir(), '.local/share'))
  const folders = [path.join(home.dir(), '.warp/themes'), path.join(data, 'warp-terminal/themes')]
  const roaming = home.appData()
  if (roaming) folders.push(path.join(roaming, 'warp/Warp/data/themes'))
  const files: string[] = []
  for (const dir of folders) {
    const found = await walk(dir).catch(() => [])
    for (const { path: file } of found) if (/\.ya?ml$/i.test(file)) files.push(path.join(dir, file))
  }
  return (await Promise.all(files.sort().map(readWarp))).filter((theme) => theme !== null)
}

/** A Warp theme file; null when it is none. */
export async function readWarp(file: string): Promise<NamedTheme | null> {
  const text = await readText(file)
  return text === null ? null : parseWarp(text, path.parse(file).name.replaceAll(/[_-]/g, ' '))
}

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']

export function parseWarp(text: string, name: string): NamedTheme | null {
  try {
    const raw = fields(parse(text))
    const { normal, bright } = fields(raw.terminal_colors)
    // A gradient has two colours: the first stands for it.
    const first = (value: unknown): string => color(value && typeof value === 'object' ? Object.values(value)[0] : value)
    return usable({
      name: typeof raw.name === 'string' ? raw.name : name,
      fg: first(raw.foreground),
      bg: first(raw.background),
      cursor: first(raw.cursor) || first(raw.accent),
      selection: '',
      palette: [normal, bright].flatMap((colors) => ANSI.map((c) => color(fields(colors)[c])))
    })
  } catch {
    return null
  }
}
