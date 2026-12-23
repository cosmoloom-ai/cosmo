import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { run } from '../../src/cmd/main'

/** What a command answered. */
export interface Answer {
  code: number
  out: string
  err: string
}

/** Runs `cosmo` with these arguments; `stdin` is what it reads, `reply` what the user types. */
export async function cosmo(args: string[], { stdin = '', reply }: { stdin?: string; reply?: string } = {}): Promise<Answer> {
  const answer = { code: 0, out: '', err: '' }
  answer.code = await run(args, {
    out: (text) => void (answer.out += text),
    err: (text) => void (answer.err += text),
    stdin: async () => stdin,
    ask: async (question) => {
      answer.err += question
      return reply ?? ''
    },
    interactive: reply !== undefined
  })
  return answer
}

export interface Place {
  /** A workspace, and the current folder. */
  root: string
  config: string
}

/** All a command under test sees of the real environment: the rest could lead it to the user's agents, accounts or settings. */
const KEPT = /^(PATH|PATHEXT|TMPDIR|TEMP|TMP|SystemRoot|ComSpec|SHELL|NODE_ENV|VITEST.*)$/i

/** Gives every test folders of its own for the workspace, the settings and the home folder. */
export function usePlace(): Place {
  const place: Place = { root: '', config: '' }
  const before = { cwd: process.cwd(), env: { ...process.env } }
  let base = ''
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-')))
    process.env = Object.fromEntries(Object.entries(process.env).filter(([name]) => KEPT.test(name)))
    place.root = path.join(base, 'ws')
    place.config = path.join(base, 'config')
    process.env.COSMO_CONFIG_DIR = place.config
    // For the programs a test starts.
    process.env.COSMO_KEYCHAIN = 'memory'
    process.env.HOME = process.env.USERPROFILE = process.env.COSMO_HOME_DIR = path.join(base, 'home')
    for (const folder of [path.join(place.root, '.cosmo'), place.config, process.env.COSMO_HOME_DIR]) fs.mkdirSync(folder, { recursive: true })
    process.chdir(place.root)
  })
  afterEach(() => {
    process.chdir(before.cwd)
    process.env = { ...before.env }
    fs.rmSync(base, { recursive: true, force: true })
  })
  return place
}
