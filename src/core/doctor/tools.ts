import fs from 'node:fs'
import path from 'node:path'

/** A program the repository's own files call for, and the file that does. */
export interface Requirement {
  command: string
  file: string
}

const LOCKFILES: [file: string, manager: string][] = [
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm']
]

const TOOLS: [file: string, command: string][] = [
  ['Cargo.toml', 'cargo'],
  ['go.mod', 'go'],
  ['uv.lock', 'uv'],
  ['Gemfile', 'bundle']
]

/** The programs the repository at `root` needs. */
export function toolRequirements(root: string): Requirement[] {
  const has = (file: string): boolean => fs.existsSync(path.join(root, file))
  const needed: Requirement[] = []
  if (has('package.json')) {
    const [file, manager] = LOCKFILES.find(([f]) => has(f)) ?? ['package.json', 'npm']
    if (manager !== 'bun') needed.push({ command: 'node', file: 'package.json' })
    needed.push({ command: manager, file })
  }
  for (const [file, command] of TOOLS) if (has(file)) needed.push({ command, file })
  // uv brings its own Python.
  const python = has('uv.lock') ? undefined : ['pyproject.toml', 'requirements.txt'].find(has)
  if (python) needed.push({ command: process.platform === 'win32' ? 'python' : 'python3', file: python })
  return needed
}
