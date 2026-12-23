import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { capture } from '../process'
import { decodeUtf8 } from '../store/files'
import { writeAtomic } from '../store'
import type { Json } from './json'

/**
 * What a session may do without asking: `read` only reads (it has no tools for more), `ask` asks before every write and
 * command, `edit` writes in the project freely, `all` runs commands too.
 */
export type Access = 'read' | 'ask' | 'edit' | 'all'

export function accessOf(args: readonly string[]): Access {
  return args.includes('--read-only') ? 'read' : args.includes('--allow-all') ? 'all' : args.includes('--auto-edit') ? 'edit' : 'ask'
}

/** The tools as the model is told about them. */
export function toolsFor(access: Access): object[] {
  const reading = [
    tool('list_files', 'List a directory relative to the project root. Use . for the root.', ['path']),
    tool('read_file', 'Read a project text file by relative path.', ['path'])
  ]
  if (access === 'read') return reading
  return [
    ...reading,
    tool('write_file', 'Create or replace a project file after user approval.', ['path', 'content']),
    tool('run_command', 'Run a shell command in this project after user approval.', ['command'])
  ]
}

function tool(name: string, description: string, required: string[]): object {
  const properties = Object.fromEntries(required.map((field) => [field, { type: 'string' }]))
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

const MAX_FILE = 256 * 1024
const COMMAND_LIMIT_MS = 90_000

/** Runs the model's tool calls in a project. */
export class Tools {
  constructor(
    private readonly root: string,
    private readonly access: Access,
    /** Asks the user; throws when they decline. */
    private readonly approve: (call: string, tool: string, detail: string) => Promise<void>
  ) {}

  /** What a call gives; throws with what the model is told when it fails. */
  async run(call: string, name: string, args: Json | undefined): Promise<string> {
    const field = (key: string): string => {
      const value: unknown = args?.[key]
      if (typeof value !== 'string') throw new Error(`Missing ${key}`)
      return value
    }
    if (name === 'list_files') return this.list(projectPath(this.root, field('path')))
    if (name === 'read_file') return this.read(projectPath(this.root, field('path')))
    if (name === 'write_file' && this.access !== 'read') return this.write(call, field('path'), field('content'))
    if (name === 'run_command' && this.access !== 'read') return this.command(call, field('command'))
    throw new Error(`Tool not available: ${name}`)
  }

  private async list(dir: string): Promise<string> {
    return (await fsp.readdir(dir)).filter((name) => !OWN.test(name)).slice(0, 300).join('\n')
  }

  private async read(file: string): Promise<string> {
    const stat = await fsp.stat(file)
    const text = stat.isFile() && stat.size <= MAX_FILE ? decodeUtf8(await fsp.readFile(file)) : null
    if (text === null) throw new Error('Expected a text file up to 256 KiB')
    return text
  }

  private async write(call: string, given: string, content: string): Promise<string> {
    const file = projectPath(this.root, given)
    if (this.access === 'ask') {
      await this.approve(call, 'write_file', `${file}\n${content}`)
      // A folder may have become a link while the user was reading.
      if (projectPath(this.root, given) !== file) throw new Error('File path changed')
    }
    await fsp.mkdir(path.dirname(file), { recursive: true })
    writeAtomic(file, content)
    return 'Saved'
  }

  private async command(call: string, command: string): Promise<string> {
    if (this.access !== 'all') await this.approve(call, 'run_command', command)
    const [shell, flag] = process.platform === 'win32' ? ['cmd.exe', '/C'] : ['/bin/sh', '-c']
    const { code, success, stdout, stderr } = await capture(shell, [flag, command], { cwd: this.root, limit: COMMAND_LIMIT_MS })
    const output = [stdout, stderr].map((s) => s.trimEnd()).filter(Boolean).join('\n')
    if (!success) throw new Error(`${output}\n[exit code ${code ?? 'none: stopped by a signal'}]`.trim())
    return output
  }
}

/** Git's and Cosmo's own folders, at any depth. */
const OWN = /^\.(?:git|cosmo)$/i

/** The real path of a file the model names in the project `root` (itself a real path). Throws when it leads outside. */
export function projectPath(root: string, given: string): string {
  if (path.isAbsolute(given)) throw new Error('Use a relative path')
  const wanted = path.join(root, given)
  // The part that is there may be a link to anywhere; the rest is new.
  let there = wanted
  while (!fs.lstatSync(there, { throwIfNoEntry: false })) there = path.dirname(there)
  const real = path.join(fs.realpathSync.native(there), path.relative(there, wanted))
  const steps = path.relative(root, real).split(path.sep)
  if (steps[0] === '..' || path.isAbsolute(steps.join(path.sep)) || steps.some((step) => OWN.test(step))) throw new Error('Outside project files')
  return real
}
