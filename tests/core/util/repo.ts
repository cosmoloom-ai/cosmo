import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { folder } from './sandbox'
import { workspace_trust } from '../../../src/core/config'

// Never the user's git settings (a signing key, an editor, hooks). Git knows this name on Windows too, and not the one Windows has for it.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com'
})

/** A new empty folder, by its real path; gone after the test file, with everything else it wrote. */
export const tempDir = (): string => folder('repo')

/** git as a test's own preparation runs it. */
export const git = (dir: string, ...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
}

export const read = (dir: string, name: string): string => fs.readFileSync(path.join(dir, name), 'utf8')

export function commit(dir: string, message: string, files: Record<string, string> = {}): string {
  write(dir, files)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', message)
  return git(dir, 'rev-parse', 'HEAD')
}

/** A trusted repository on `main` with one commit of `a.txt`. */
export function repo(): string {
  const dir = tempDir()
  git(dir, 'init', '-q', '-b', 'main')
  commit(dir, 'init', { 'a.txt': 'a\n' })
  workspace_trust.setTrusted(dir, true)
  return dir
}
