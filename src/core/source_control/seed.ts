import fsp from 'node:fs/promises'
import path from 'node:path'
import { readBounded } from '../git'

/** A title from the last part of a branch name (`cosmo/fix-login_bug` → `Fix login bug`). */
export function titleFromBranch(branch: string): string {
  const name = branch.trim().replace(/^refs\/heads\//, '')
  const words = name.slice(name.lastIndexOf('/') + 1).split(/[-_]+/).filter(Boolean).join(' ')
  return words ? words[0]!.toUpperCase() + words.slice(1) : name
}

/** One of the branch's commits. */
export interface SeedCommit {
  subject: string
  body: string
}

/** The first title and body, as GitHub fills them: one commit gives its own; several give the branch's title and a list of theirs. */
export function seed(branch: string, commits: readonly SeedCommit[]): [title: string, body: string] {
  const [first, ...others] = commits.filter((c) => c.subject)
  if (first && !others.length) return [first.subject, first.body]
  return [titleFromBranch(branch), first ? [first, ...others].map((c) => `- ${c.subject}`).join('\n') : '']
}

/** The commits since `base`, the oldest first. */
export async function commitsSince(cwd: string, base: string): Promise<SeedCommit[]> {
  const log = await readBounded(cwd, ['log', '--reverse', '-z', '--format=%s%x1f%b', '--end-of-options', `${base}..HEAD`])
  return log.split('\0').filter(Boolean).map((record) => {
    const [subject = '', body = ''] = record.split('\x1f')
    return { subject: subject.trim(), body: body.trim() }
  })
}

/** The repository's pull request template. */
export async function prTemplate(root: string): Promise<string | null> {
  for (const dir of ['.github', '', 'docs']) {
    for (const name of ['pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md']) {
      const text = await fsp.readFile(path.join(root, dir, name), 'utf8').catch(() => '')
      if (text.trim()) return text
    }
  }
  return null
}
