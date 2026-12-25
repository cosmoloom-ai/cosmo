import { MOST_TRIES } from '../core/pull_follow'
import type { FollowRow } from '../shared/pull_follow'
import { call } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'

/** The pull requests that are followed; with a number and `on` or `off` one is, or not any more. */
export async function follow(c: Context, { words: [named, to] }: Words): Promise<void> {
  const number = named === undefined ? null : Number(named.replace(/^#/, ''))
  if (number !== null && (!Number.isInteger(number) || number < 1 || to === undefined)) throw new Usage()
  const change = number === null ? {} : { number, on: choice('state', to!, ['on', 'off']) === 'on', cwd: process.cwd() }
  // GitHub is asked before it begins.
  const all: FollowRow[] = await call(c, 'pull.follow', change, 60_000)
  c.answer(all, () => {
    if (all.length === 0) c.say('No pull request is followed.')
    for (const { number, on, word, detail, tries } of all) c.say(`#${number}  ${on ? 'on' : 'off'}  ${tries}/${MOST_TRIES} tries  ${[word, detail].filter(Boolean).join(': ')}`)
  })
}
