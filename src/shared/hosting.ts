import type { Method } from '../core/gh_actions'

/** What a new pull request starts with. */
export interface NewPull {
  title: string
  body: string
  base: string
  draft: boolean
}
export interface PullForm extends NewPull {
  branch: string
  /** Branches it can go into. */
  bases: string[]
  /** What happens before it is opened. */
  first: { commit: number; push: boolean }
  /** The pull request whose branch is the base's: this one would stand on top of it. */
  below: { number: number; title: string } | null
}

/** How a pull request can be merged now. */
export interface MergeChoice {
  /** The repository's default first. */
  methods: Method[]
  can: boolean
  /** It can wait for its checks and merge then. */
  auto: boolean
  /** It waits already. */
  waiting: boolean
  /** Its base has a merge queue: a pull request goes there, and is merged when its turn comes. */
  queue: boolean
}
