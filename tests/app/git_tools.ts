import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { TestApp } from './harness'

const SETTINGS = ['user.name=Ada', 'user.email=ada@example.com', 'commit.gpgsign=false'].flatMap((setting) => ['-c', setting])
/** git as a test prepares its own throw-away repositories with it; looking at them never gets in the app's way. */
export const git = (dir: string, ...args: string[]): string => execFileSync('git', [...SETTINGS, ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' } }).trim()

export function write(dir: string, files: Record<string, string | Buffer>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
}

/** Makes a project folder a repository with one commit, and a bare folder beside it its remote. */
export function repository(dir: string, { remote = false } = {}): void {
  git(dir, 'init', '-q', '-b', 'main')
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.cosmo/\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'Start the shop')
  if (!remote) return
  git(path.dirname(dir), 'init', '-q', '--bare', '-b', 'main', `${path.basename(dir)}.git`)
  git(dir, 'remote', 'add', 'origin', path.join(path.dirname(dir), `${path.basename(dir)}.git`))
  git(dir, 'push', '-q', '-u', 'origin', 'main')
}

/** Asks the main process, as the window does. */
export const call = <T>(t: TestApp, name: string, ...args: unknown[]): Promise<T> =>
  t.page.evaluate(async ([name, args]) => {
    const result = await window.cosmo.call(name, args)
    if ('error' in result) throw new Error(result.error.message)
    return result.ok as never
  }, [name, args] as const)
