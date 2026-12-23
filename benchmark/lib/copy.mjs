// Fresh working copies: the start commit of a task as the only commit of a new repository.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { environment, git, settings, sh, work } from './common.mjs'

function fetched(task) {
  const store = join(work, 'cache', 'git', task.project)
  if (!existsSync(store)) {
    mkdirSync(store, { recursive: true })
    git(store, ['init', '-q', '--bare'])
  }
  try {
    git(store, ['cat-file', '-e', `${task.start}^{commit}`])
  } catch {
    git(store, ['fetch', '-q', '--depth', '1', task.repo, task.start])
  }
  return store
}

const author = {
  GIT_AUTHOR_NAME: 'Project', GIT_AUTHOR_EMAIL: 'project@example.com', GIT_AUTHOR_DATE: '2026-12-01T12:00:00Z',
  GIT_COMMITTER_NAME: 'Project', GIT_COMMITTER_EMAIL: 'project@example.com', GIT_COMMITTER_DATE: '2026-12-01T12:00:00Z',
}

// Writes the project into `dir`. No upstream history, remotes or tags come along.
export function copyStart(task, dir) {
  const store = fetched(task)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  git(dir, [`--git-dir=${store}`, `--work-tree=${dir}`, 'checkout', '-q', '-f', task.start, '--', '.'])
  for (const path of task.remove ?? []) rmSync(join(dir, path), { recursive: true, force: true })
  if (existsSync(join(task.dir, 'start'))) cpSync(join(task.dir, 'start'), dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'main'])
  sh(`printf '%s\\n' .venv node_modules >> .git/info/exclude`, { cwd: dir, quiet: true })
  git(dir, ['add', '-A', '-f'])
  git(dir, ['commit', '-q', '--no-verify', '-m', 'Start'], { env: { ...process.env, ...author } })
  return git(dir, ['rev-parse', 'HEAD']).trim()
}

export function install(task, dir) {
  const tools = join(work, 'tools')
  if (task.install.some(command => command.startsWith('pnpm ')) && !existsSync(join(tools, 'node_modules', 'pnpm'))) {
    sh(`npm install --silent --prefix '${tools}' pnpm@${settings().pnpm}`, { quiet: true })
  }
  const from = performance.now()
  for (const command of task.install) sh(command, { cwd: dir, env: environment(task.env), quiet: true })
  return seconds(from)
}

export const seconds = from => Math.round((performance.now() - from) / 100) / 10
