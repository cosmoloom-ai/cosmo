import { commentsPrompt } from '../gh'
import { fixChecksPrompt } from '../sc_ai'
import type { Standing, Work } from './next'

const RULES = `When your turn ends, Cosmo commits what you changed and pushes it to the pull request; its checks run again then.
- Do not commit, push, merge or close anything, and write nothing on the host.
- Do not make a check pass by switching it off, skipping a test or asking less of it. When something cannot be repaired here, leave it and say why.
- End your answer with one line \`Commit: <what your change does, at most 70 characters>\`.`

/** What the agent gets: the failed checks with the ends of their logs, the comments, or both. */
export function requestFor({ number, title, url }: Standing, { broken, comments }: Work, logs: string, worktree: string): string {
  return [
    ...(broken.length > 0 ? [fixChecksPrompt(number, title, url, worktree, broken, logs)] : []),
    ...(comments.length > 0 ? [commentsPrompt(number, title, url, comments, worktree)] : []),
    RULES
  ].join('\n\n')
}

/** The agent's own words for the commit, from the end of its answer; else plain ones. */
export function commitMessageOf(answer: string, { broken }: Work, number: number): string {
  const said = [...answer.matchAll(/^[\s>*`_]*Commit:[*`_]*[ \t]*(.+)$/gm)].at(-1)?.[1]?.replace(/^[`"'*_\s]+|[`"'*_\s]+$/g, '')
  return said || (broken.length > 0 ? `Repair the checks of #${number}` : `Address the review of #${number}`)
}
