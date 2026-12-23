import fs from 'node:fs'
import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, writeJson } from '../store'
import { fields, optStr } from '../util/fields'
import { FileCache } from '../util/file_cache'
import { ancestors, inside } from '../util/paths'
import * as forwards from './forwards'
import { MachineStore, type Machine } from './machines'
import { commandLine } from './shell'
import * as ssh from './ssh'
import * as wsl from './wsl'

export { Machine, MachineStore, type Forward, type Kind } from './machines'

/*
 * Workspaces on other machines: saved SSH hosts and WSL distros.
 *
 * Cosmo itself never runs there. Terminals and agents are `ssh -t …` in local terminals, where whatever ssh asks is answered.
 * An SSH workspace is a local stand-in folder, `<config>/remote/<machine id>/<name>`, whose `.cosmo/remote.json` says which
 * folder of which machine it stands for. A WSL workspace is a folder of the distro's share: files and git are read through
 * the share, programs run in Linux.
 */

const MARKER = path.join('.cosmo', 'remote.json')

interface Marker {
  machine: string
  folder: string
}

const readMarker = (file: string): Marker | null =>
  readJson(file, (raw) => {
    const o = fields(raw)
    // Earlier stand-ins call it `path`.
    const [machine, folder] = [optStr(o.machine), optStr(o.folder) ?? optStr(o.path)]
    return machine && folder ? { machine, folder } : null
  })

const markers = new FileCache(readMarker, null)
const markerOf = (dir: string): Marker | null => markers.get(path.join(dir, MARKER))

/** Where a folder of this computer really is. */
export type Place = { kind: 'ssh'; machine: Machine; path: string } | { kind: 'wsl'; distro: string; path: string }

export const standInBase = (): string => path.join(configDir(), 'remote')

/**
 * Where `dir` is, or null for this computer. Only a distro's share and what lies under the stand-ins can be elsewhere. The
 * share is an ordinary folder until its distro is a machine; a machine removed or not in use makes its folders local again.
 */
export function placeOf(dir: string): Place | null {
  const share = wsl.splitUnc(dir)
  if (share) {
    const { distro } = share
    const known = MachineStore.user().list().some((m) => m.kind === 'wsl' && m.enabled && m.distro.toLowerCase() === distro.toLowerCase())
    return known ? { kind: 'wsl', ...share } : null
  }
  if (!inside(dir, standInBase())) return null
  for (const root of ancestors(dir)) {
    const marker = markerOf(root)
    if (!marker) continue
    const machine = MachineStore.user().find(marker.machine)
    return machine?.kind === 'ssh' && machine.enabled ? { kind: 'ssh', machine, path: below(marker.folder, path.relative(root, dir)) } : null
  }
  return null
}

/** A folder of the machine, and the same subfolder as here. */
function below(folder: string, relative: string): string {
  const base = folder.replace(/\/+$/, '')
  return relative ? `${base}/${relative.replaceAll(path.sep, '/')}` : base || '/'
}

/** The machine to name beside a workspace; null: this computer. */
export function badgeOf(root: string): string | null {
  const place = placeOf(root)
  return place && (place.kind === 'ssh' ? place.machine.label : `WSL · ${place.distro}`)
}

/** The stand-in for a folder of an SSH machine: one per folder, made the first time. It opens as a workspace. */
export function standIn(machine: Machine, typed: string): string {
  const folder = typed.trim()
  if (!folder) throw new Error(`type the folder on ${machine.label} to open`)
  if (!/^[/~]/.test(folder)) throw new Error(`a folder on ${machine.label} starts with / or ~`)
  const home = path.join(standInBase(), machine.id)
  const bare = (p: string): string => p.replace(/\/+$/, '')
  fs.mkdirSync(home, { recursive: true })
  const known = standInsBelow(home, 2).find(({ marker }) => marker.machine === machine.id && bare(marker.folder) === bare(folder))
  if (known) return known.dir
  const dir = newFolder(home, folderName(folder))
  writeJson(path.join(dir, MARKER), { machine: machine.id, folder })
  return dir
}

/** The stand-ins at most `depth` folders down (earlier ones sat one deeper). */
function standInsBelow(dir: string, depth: number): { dir: string; marker: Marker }[] {
  const folders = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name))
  return folders.flatMap((child) => {
    const marker = markerOf(child)
    if (marker) return [{ dir: child, marker }]
    return depth > 1 ? standInsBelow(child, depth - 1) : []
  })
}

/** Makes `<name>`, or `<name>-2`… when there is one. */
function newFolder(parent: string, name: string): string {
  for (let n = 1; ; n++) {
    const dir = path.join(parent, n === 1 ? name : `${name}-${n}`)
    try {
      fs.mkdirSync(dir)
      return dir
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

/** A folder name for the last part of a folder on a machine. */
function folderName(folder: string): string {
  const last = folder.split('/').findLast((part) => part && part !== '~') ?? 'home'
  return last.replace(/[^\p{L}\p{N}\-_. ]/gu, '_').replace(/^[. ]+|[. ]+$/g, '') || 'folder'
}

/** What a new terminal in `cwd` runs when that is on a machine. */
export function shellCommand(cwd: string): wsl.Command | null {
  const place = placeOf(cwd)
  if (!place) return null
  if (place.kind === 'wsl') return wsl.shellArgv(place.distro, place.path)
  forwards.ensureSaved(place.machine)
  return ssh.shellArgv(place.machine, place.path)
}

/** An agent's launch when `cwd` is on a machine: its command line, run there through the user's login shell. */
export function agentCommand(cwd: string, program: string, args: readonly string[], env: readonly (readonly [string, string])[]): wsl.Command | null {
  const place = placeOf(cwd)
  if (!place) return null
  const line = commandLine(remoteProgram(program), args, env.filter(mayTravel))
  if (place.kind === 'wsl') return wsl.execArgv(place.distro, place.path, line)
  forwards.ensureSaved(place.machine)
  return ssh.execArgv(place.machine, place.path, line)
}

const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|PWD|AUTH(?!OR(?!I))|CRED|COOKIE|PRIVATE/i

/** Whether a variable goes along to the machine: settings do, what looks like a secret never does. */
function mayTravel([name, value]: readonly [string, string]): boolean {
  // `MAX_THINKING_TOKENS=8000` is a count.
  if (/_TOKENS$/i.test(name) && /^\d{1,9}$/.test(value)) return true
  const passwordInUrl = /:\/\/[^/@\s]*:[^/@\s]*@/.test(value)
  return !SECRET_NAME.test(name) && !passwordInUrl
}

/** The program to run there: `C:\…\claude.cmd` or `/usr/local/bin/claude` here is `claude` there. */
const remoteProgram = (program: string): string => program.replace(/^.*[\\/]/s, '').replace(/\.(exe|cmd|bat|ps1)$/i, '')
