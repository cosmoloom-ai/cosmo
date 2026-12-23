import { execFileSync } from 'node:child_process'

/** Makes a project a repository with one commit on `main`, and branches there. For `launch({ prepare })`. */
export function repository(folder: string, ...branches: string[]): void {
  const git = (...args: string[]): void => void execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: folder })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'Start')
  for (const branch of branches) git('branch', branch)
}
