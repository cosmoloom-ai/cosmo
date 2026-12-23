import fs from 'node:fs/promises'
import path from 'node:path'
import { AppConfig, type ProviderSettings } from '../config'
import { which } from '../process'
import { Emitter } from '../util/emitter'
import { availableHere } from './catalog'
import { agentKinds, specOf } from './specs'
import { opencodeV2 } from './opencode'
import type { AgentKind } from './types'

/** Which agents are installed. `refresh` checks them all at once; the views read its last answer and hear of a new one. */

const changes = new Emitter<{ change: void }>()
let found: ReadonlySet<AgentKind> | null = null
let hiddenKinds: ReadonlySet<AgentKind> = new Set()
let checking: Promise<void> | null = null

/** Called on every new answer: installed agents, saved keys, sign-ins. Returns how to stop. */
export const onChange = (listener: () => void): (() => void) => changes.on('change', listener)

/** Something the views show about agents is new. */
export const bump = (): void => changes.emit('change')

/** Is the agent installed? null: not checked yet. */
export const installed = (kind: AgentKind): boolean | null => found && found.has(kind)

/** Left out of the lists, being another installed agent under a second name: OpenCode 2, once `opencode` is version 2 itself. */
export const hidden = (kind: AgentKind): boolean => hiddenKinds.has(kind)

/** The agents to offer. */
export const listed = (): AgentKind[] => agentKinds().filter((kind) => !hidden(kind))

/** Check every agent again. Callers at the same moment share one check. */
export function refresh(config: AppConfig): Promise<void> {
  checking ??= check(config).finally(() => (checking = null))
  return checking
}

async function check(config: AppConfig): Promise<void> {
  const kinds = new Set(await installedAgents(config))
  const v2 = kinds.has('opencode') && (await opencodeV2('opencode', AppConfig.provider(config, 'opencode')))
  hiddenKinds = new Set(v2 ? ['opencode2'] : [])
  found = kinds
  bump()
}

/** The agents whose commands are on this computer. */
export async function installedAgents(config: AppConfig): Promise<AgentKind[]> {
  const names = await namesOnPath()
  return agentKinds().filter((kind) => isInstalled(AppConfig.provider(config, kind), names))
}

function isInstalled({ kind, command }: ProviderSettings, names: ReadonlySet<string>): boolean {
  const spec = specOf(kind)
  if (!availableHere(spec)) return false
  const has = (program: string): boolean => (/[/\\]/.test(program) || names.has(withoutExtension(program))) && which(program) !== null
  const commands = command === spec.command ? [command, ...spec.aliases] : [command]
  return commands.some(has) && spec.requires.every(has)
}

/**
 * The names of all files on PATH: one read a folder instead of a look for each of a hundred commands in each folder. Whether a
 * name is really a program is for `which` to say.
 */
async function namesOnPath(): Promise<Set<string>> {
  const folders = new Set((process.env.PATH ?? '').split(path.delimiter).filter(Boolean))
  const names = await Promise.all([...folders].map((folder) => fs.readdir(folder).catch(() => [])))
  return new Set(names.flat().map(withoutExtension))
}

/** As names compare on macOS and Windows; there without `.exe`, `.cmd` and the like. */
const withoutExtension = (name: string): string => (process.platform === 'win32' ? name.replace(/\.\w+$/, '') : name).toLowerCase()
