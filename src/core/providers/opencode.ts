import fs from 'node:fs'
import os from 'node:os'
import type { ProviderSettings } from '../config'
import { run, which } from '../process'
import { logWarn } from '../store/log'
import { resolveCommand } from './command'
import type { AgentKind, Env } from './types'

// What differs between OpenCode 1 and 2. Version 2's main command has no `--model`: the model goes in its inline config.

/** The major number of the first `x.y…` word: `opencode v2.4.5`, `1.14.2`. */
export function versionMajor(text: string): number | null {
  const found = /(?:^|\s)[vV]*(\d+)\.\d/.exec(text)?.[1]
  return found === undefined ? null : Number(found)
}

/** What commands said of themselves, by what is installed, so an upgrade is asked again. */
const answers = new Map<string, Promise<string | null>>()

/** What `command` prints for `flag`; null when it says nothing (not installed, no answer within a few seconds). */
async function ask(command: string, flag: '--version' | '--help'): Promise<string | null> {
  const file = which(command)
  const stat = file && fs.statSync(file, { throwIfNoEntry: false })
  if (!file || !stat) return null
  // npm gives every version's files the same old time; the link to them and the inode are new.
  const question = [flag, file, fs.lstatSync(file).mtimeMs, stat.ino, stat.mtimeMs, stat.size].join('\0')
  let answer = answers.get(question)
  if (!answer) {
    answer = run(command, [flag], { cwd: os.tmpdir(), limit: 10_000 }).catch(() => null)
    answers.set(question, answer)
    if ((await answer) === null) answers.delete(question)
  }
  return answer
}

/** The major version of an OpenCode command; null when it cannot be told. */
export const opencodeMajor = async (command: string): Promise<number | null> => versionMajor((await ask(command, '--version')) ?? '')

/**
 * OpenCode 2 in its terminal works through a background server that all its sessions share. That one never hears of the model and the MCP
 * servers a session gets in its inline config: such a session needs a server of its own.
 */
export const ownServer = async (command: string): Promise<string[]> => ((await ask(command, '--help'))?.includes('--standalone') ? ['--standalone'] : [])

/** Is this OpenCode 2: the `opencode2` entry, or an `opencode` command of version 2 or later? */
export async function opencodeV2(kind: AgentKind, settings: ProviderSettings): Promise<boolean> {
  if (kind === 'opencode2') return true
  return kind === 'opencode' && ((await opencodeMajor(resolveCommand(settings))) ?? 0) >= 2
}

const CONFIG = 'OPENCODE_CONFIG_CONTENT'

/**
 * The inline config with `model` set, on top of the one `env` (the last) or Cosmo's own environment gives. Nothing when that is not
 * plain JSON (comments): a rewrite would lose what the user wrote, so OpenCode starts with its own default model.
 */
export function modelConfig(env: Env, model: string): Env {
  const given = (env.findLast(([name]) => name === CONFIG)?.[1] ?? process.env[CONFIG] ?? '').trim()
  try {
    const config: unknown = given ? JSON.parse(given) : {}
    if (typeof config === 'object' && config !== null && !Array.isArray(config)) return [[CONFIG, JSON.stringify({ ...config, model })]]
  } catch {
    // Not plain JSON.
  }
  logWarn(`OpenCode: ${CONFIG} isn't plain JSON, so the chosen model is not given`)
  return []
}
