/**
 * Following a pull request: an agent repairs what its checks and its reviewers find, a few times at most, and the user merges. Here is what
 * is remembered of it, what is to be done next and what the agent is told; `main/git/pull_follow.ts` does it.
 */
export { type Follow, followsOf, forget, keep, type Stop } from './pull_follow/book'
export { type Broken, MOST_TRIES, type Next, nextFor, settledBefore, type Standing, type Work } from './pull_follow/next'
export { commitMessageOf, requestFor } from './pull_follow/words'
