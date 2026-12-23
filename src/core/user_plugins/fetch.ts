import fs from 'node:fs/promises'
import { userAsked } from '../git_trust'
import { run, RunError } from '../process'

/** How long one git command may take: a transfer that moves but crawls. One that stalls is given up after 30 seconds. */
const LIMIT_MINUTES = 10

/**
 * Check out `reference` (null: the default branch) of the repository `url` into the new folder `dir`, without its history. Returns the
 * commit. Git never asks for credentials.
 */
export async function fetchCheckout(url: string, reference: string | null, dir: string): Promise<string> {
  if (reference?.startsWith('-')) throw new Error(`\`${reference}\` is not a branch, a tag or a commit`)
  await fs.mkdir(dir, { recursive: true })
  // A new folder of Cosmo's own, for something the user asked for: no workspace's git runs.
  return userAsked(async () => {
    await git(dir, 'init', '-q')
    await git(dir, 'remote', 'add', 'origin', url)
    await git(dir, 'fetch', '--depth', '1', 'origin', reference ?? 'HEAD')
    await git(dir, 'checkout', '-q', '--detach', 'FETCH_HEAD')
    return git(dir, 'rev-parse', 'HEAD')
  })
}

async function git(cwd: string, command: string, ...args: string[]): Promise<string> {
  const settings = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=30', '-c', 'advice.detachedHead=false']
  try {
    return (await run('git', [...settings, command, ...args], { cwd, limit: LIMIT_MINUTES * 60_000 })).trim()
  } catch (e) {
    if (!(e instanceof RunError)) throw e
    if (e.kind === 'timed_out') throw new Error(`git ${command} did not finish within ${LIMIT_MINUTES} minutes`)
    throw new Error(e.kind === 'failed' ? `git ${command} failed: ${e.message}` : e.message)
  }
}
