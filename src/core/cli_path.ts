import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cosmoCli } from './doctor'
import * as home from './home'
import { newId } from './model'
import { quote, system } from './powershell'
import { run } from './process'
import { envValue } from './process/windows'
import { comparable, inside } from './util/paths'

/**
 * The `cosmo` command for the user's own terminals, set up when they ask for it (agents find it anyway): on macOS and Linux
 * a link `~/.local/bin/cosmo`, on Windows the command's folder in the user's `Path`. `no_cli`: this build has none beside it.
 */
export type State = { kind: 'no_cli' } | Place

/** Where it goes, and whether it is there; `blocked`: something else is. */
interface Place {
  kind: 'registered' | 'not_registered' | 'blocked'
  path: string
}

const WINDOWS = process.platform === 'win32'

/** The command shipped with this program, not another one on PATH. */
function shipped(): string | null {
  const file = cosmoCli()
  const folders = [path.dirname(process.execPath), (process as { resourcesPath?: string }).resourcesPath]
  return file && folders.some((folder) => folder && inside(file, folder)) ? file : null
}

export async function state(): Promise<State> {
  const cli = shipped()
  if (!cli) return { kind: 'no_cli' }
  if (!WINDOWS) return linkState(cli)
  const folder = path.dirname(cli)
  return { kind: pathHas(await userPath(), folder) ? 'registered' : 'not_registered', path: folder }
}

/** Set it up; returns where it is now. */
export async function register(): Promise<string> {
  const cli = shipped()
  if (!cli) throw new Error('the cosmo command is not next to the app')
  return WINDOWS ? addToUserPath(path.dirname(cli)) : link(cli)
}

// ---- macOS and Linux ----

export function linkState(cli: string): Place {
  const file = path.join(home.dir(), '.local', 'bin', 'cosmo')
  // A link to nothing is what an app that was moved or replaced leaves behind.
  if (!fs.existsSync(file)) return { kind: 'not_registered', path: file }
  return { kind: fs.realpathSync(file) === fs.realpathSync(cli) ? 'registered' : 'blocked', path: file }
}

/** Never replaces another command. */
export function link(cli: string): string {
  const { kind, path: file } = linkState(cli)
  if (kind === 'blocked') throw new Error(`${file} already exists and is not Cosmo's`)
  if (kind === 'not_registered') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.rmSync(file, { force: true })
    fs.symlinkSync(cli, file)
  }
  return file
}

// ---- Windows ----

/**
 * The user's `Path` as it is stored, with its `%VARIABLES%`; empty when there is none. `reg` writes the exact text to a file,
 * and costs a fraction of a PowerShell: the setup guide asks again and again.
 */
async function userPath(): Promise<string> {
  const file = path.join(os.tmpdir(), `cosmo-${newId('environment')}.reg`)
  try {
    await run('reg', ['export', 'HKCU\\Environment', file, '/y'], { cwd: os.tmpdir(), limit: 10_000 })
    return pathIn(await fsp.readFile(file, 'utf16le'))
  } finally {
    await fsp.rm(file, { force: true })
  }
}

/** The `Path` in an exported registry key: as text, or in bytes over several lines. */
export function pathIn(exported: string): string {
  const value = /^"Path"=((?:.*\\\r?\n)*.*?)\r?$/im.exec(exported)?.[1] ?? ''
  if (value.startsWith('"')) return value.slice(1, -1).replace(/\\(.)/g, '$1')
  const bytes = value.slice(value.indexOf(':') + 1).match(/[\da-f]{2}/gi) ?? []
  return Buffer.from(bytes.join(''), 'hex').toString('utf16le').replace(/\0+$/, '')
}

/**
 * The folder goes into the value as it is stored, or `%USERPROFILE%` and the like would freeze at what they are today. When
 * it cannot be read nothing is written: a `Path` with only Cosmo in it would break the user's other programs.
 */
async function addToUserPath(folder: string): Promise<string> {
  const stored = await userPath()
  if (!pathHas(stored, folder)) {
    const key = `[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)`
    // Setting a variable the .NET way is what tells the running programs, such as Explorer, that the environment changed.
    const tell = `[Environment]::SetEnvironmentVariable('CosmoPathChanged', $null, 'User')`
    await system.run(`${key}.SetValue('Path', ${quote(pathWith(stored, folder))}, 'ExpandString'); ${tell}`, 20_000)
  }
  return folder
}

/** Whether a `Path` value has a folder, however it is spelled. */
export function pathHas(value: string, folder: string): boolean {
  const spelled = (dir: string): string => comparable(dir.trim()).toLowerCase()
  const expanded = value.replace(/%([^%;]+)%/g, (all, name: string) => envValue(process.env, name) ?? all)
  return expanded.split(';').some((dir) => dir.trim() !== '' && spelled(dir) === spelled(folder))
}

/** The value with the folder at its end. */
export function pathWith(value: string, folder: string): string {
  const rest = value.replace(/;+$/, '')
  return rest ? `${rest};${folder}` : folder
}
