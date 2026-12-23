import os from 'node:os'
import * as process_ from '../process'
import { throughLogin } from './shell'

/**
 * WSL distros as machines (Windows). A workspace there is a folder of the distro's `\\wsl.localhost\<distro>\…` share: files
 * and git are read through the share, terminals and agents run inside Linux through `wsl.exe`.
 */
export interface Distro {
  name: string
  default: boolean
  running: boolean
  /** WSL 1 or 2; 0 when the list did not say. */
  version: number
}

const LIMIT_MS = 8000

/** What `wsl.exe` prints; empty when there is no WSL. */
async function ask(...args: string[]): Promise<string> {
  if (process.platform !== 'win32') return ''
  const out = await process_.runBytes('wsl.exe', args, { cwd: os.tmpdir(), env: { WSL_UTF8: '1' }, limit: LIMIT_MS }).catch(() => Buffer.alloc(0))
  return decode(out)
}

/** Versions that do not know `WSL_UTF8` write UTF-16. */
export const decode = (out: Buffer): string => out.toString(out.includes(0) ? 'utf16le' : 'utf8').replaceAll('\uFEFF', '')

const lines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

export async function distros(): Promise<Distro[]> {
  const [names, running, table] = await Promise.all([ask('--list', '--quiet'), ask('--list', '--running', '--quiet'), ask('--list', '--verbose')])
  return readDistros(names, running, table)
}

/** The table's state column is in the system's language and may be several words, so names and states come from the plain lists. */
export function readDistros(names: string, running: string, table: string): Distro[] {
  const up = new Set(lines(running))
  const known = lines(names)
  const rows = new Map(
    lines(table).map((line) => {
      const row = line.replace(/^\*\s*/, '')
      const name = known.filter((n) => row.startsWith(`${n} `)).sort((a, b) => b.length - a.length)[0]
      return [name, { default: line.startsWith('*'), version: Number(/\s(\d+)$/.exec(row)?.[1] ?? 0) }]
    })
  )
  return known.map((name) => ({ name, running: up.has(name), default: false, version: 0, ...rows.get(name) }))
}

/** The distro and Linux path of a share path (`\\wsl.localhost\Ubuntu\home\me`, also `\\wsl$\…`); null for any other. */
export function splitUnc(p: string): { distro: string; path: string } | null {
  const [, distro, inside] = /^(?:\\\\\?\\UNC\\|UNC\\|\\\\)wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/i.exec(p.replaceAll('/', '\\')) ?? []
  return distro ? { distro, path: `/${(inside ?? '').split('\\').filter(Boolean).join('/')}` } : null
}

/** The share path of a Linux folder. */
export const unc = (distro: string, linux: string): string => `\\\\wsl.localhost\\${distro}\\${linux.split('/').filter(Boolean).join('\\')}`

export type Command = [program: string, args: string[]]

/** The user's shell in a folder. */
export const shellArgv = (distro: string, linux: string): Command => ['wsl.exe', ['-d', distro, '--cd', linux]]

/** A shell line in a folder, through the user's login shell, so that its PATH finds the agent. */
export const execArgv = (distro: string, linux: string, line: string): Command => ['wsl.exe', ['-d', distro, '--cd', linux, '--exec', '/bin/sh', '-c', throughLogin('"$0"'), line]]

/** The user's home folder there (starts the distro); null when it does not answer. */
export async function home(distro: string): Promise<string | null> {
  const found = (await ask('-d', distro, '--exec', '/bin/sh', '-c', 'printf %s "$HOME"')).trim()
  return found.startsWith('/') ? found : null
}
