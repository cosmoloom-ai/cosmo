import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { shell } from 'electron'
import { sleep } from '../../core/util/async'

/** The editor files of a terminal open with. */
const EDITOR = ['VISUAL', 'EDITOR']
/** The file is deleted this long after another app was asked to open it. */
const READ_WITHIN_MS = 60_000

/** `code --wait` as a program and its arguments; null: the user named no editor. */
export function editorCommand(env: NodeJS.ProcessEnv): [program: string, args: string[]] | null {
  const line = EDITOR.map((name) => env[name]?.trim()).find(Boolean)
  const [program, ...args] = (line?.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/, '$2'))
  return program ? [program, args] : null
}

/** What a terminal showed, as a file nobody else can read. */
export async function writeScrollback(lines: readonly string[]): Promise<string> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cosmo-terminal-'))
  const file = path.join(folder, 'terminal.txt')
  await fs.writeFile(file, `${lines.join('\n')}\n`, { mode: 0o600 })
  return file
}

export const removeScrollback = (file: string): Promise<void> => fs.rm(path.dirname(file), { recursive: true, force: true })

/** Opens it in the app the system has for text. */
export async function openOutside(file: string): Promise<void> {
  const problem = await shell.openPath(file)
  if (problem) throw new Error(problem)
  void sleep(READ_WITHIN_MS).then(() => removeScrollback(file))
}
