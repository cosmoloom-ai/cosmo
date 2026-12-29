import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ancestors } from '../util/paths'

/** How a project's page is started when nothing serves it yet. */

/** Scripts that start a server, the usual one first. */
const SCRIPTS = ['dev', 'start', 'serve', 'develop', 'preview']
const SERVES = /\b(dev|serve|server|start|preview|runserver|watch)\b/i
const LOCKS: readonly (readonly [file: string, run: (script: string) => string])[] = [
  ['pnpm-lock.yaml', (script) => `pnpm ${script}`], ['yarn.lock', (script) => `yarn ${script}`], ['bun.lock', (script) => `bun run ${script}`], ['bun.lockb', (script) => `bun run ${script}`],
  ['package-lock.json', (script) => (script === 'start' ? 'npm start' : `npm run ${script}`)]
]
const has = (folder: string, name: string): boolean => fs.existsSync(path.join(folder, name))

/** The commands that would start one: the project's own first, then what its files say. */
export function startCommands(folder: string, own: readonly string[]): string[] {
  const commands = [...own.filter((command) => SERVES.test(command)), ...scripts(folder)]
  if (has(folder, 'manage.py')) commands.push('python3 manage.py runserver')
  if (has(folder, 'bin/rails')) commands.push('bin/rails server')
  return [...new Set(commands)].slice(0, 4)
}

function scripts(folder: string): string[] {
  try {
    const { scripts: named = {} } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    // The lock file of a monorepo is above its packages.
    const above = [...ancestors(folder)].slice(0, 6)
    const run = above.flatMap((dir) => LOCKS.filter(([file]) => has(dir, file)).map(([, how]) => how))[0] ?? LOCKS.at(-1)![1]
    return SCRIPTS.filter((name) => named[name]).map(run)
  } catch {
    return []
  }
}

/** A page that needs no server. */
export function pageFile(folder: string): { name: string; url: string } | null {
  const name = ['index.html', 'public/index.html'].find((name) => fs.existsSync(path.join(folder, name)))
  return name === undefined ? null : { name, url: pathToFileURL(path.join(folder, name)).href }
}
