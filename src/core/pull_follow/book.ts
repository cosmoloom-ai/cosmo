import path from 'node:path'
import { configDir } from '../config/dir'
import { key } from '../config/workspace_trust'
import { readJson, updateJson } from '../store'
import { bool, count, fields, listOf, mapOf, oneOf, optStr, str, strs } from '../util/fields'
import { samePath } from '../util/paths'

/** `tries`: they are used up. `failed`: the agent, the commit or the push did not get through. */
const STOPS = ['tries', 'failed'] as const
export type Stop = (typeof STOPS)[number]

/** A pull request that Cosmo follows. */
export interface Follow {
  /** Its repository on this computer. */
  cwd: string
  number: number
  /** How often an agent was asked. */
  tries: number
  /** The session that repairs it. */
  run: string | null
  /** The commit whose failed checks were given to an agent: nobody is asked about the same ones twice. */
  given: string | null
  /** The comments that were given, or were settled before. */
  seen: string[]
  /** A repair was pushed, and the user has not heard yet how its checks went. */
  owes: boolean
  /** It is over until the user turns it on again. */
  stopped: { why: Stop; detail: string } | null
}

/** In Cosmo's own folder and never in the repository: what costs tokens and pushes is turned on by whoever answers for it. */
const file = (): string => path.join(configDir(), 'pull-follows.json')

function followFrom(raw: unknown): Follow {
  const f = fields(raw)
  const stopped = f.stopped ? fields(f.stopped) : null
  return {
    cwd: str(f.cwd), number: count(f.number), tries: count(f.tries), run: optStr(f.run), given: optStr(f.given), seen: strs(f.seen), owes: bool(f.owes, false),
    stopped: stopped && { why: oneOf(stopped.why, STOPS, 'failed'), detail: str(stopped.detail) }
  }
}

/** By the project's `workspace_trust.key`. */
const projects = (raw: unknown): { projects: Record<string, Follow[]> } => {
  const f = fields(raw)
  return { ...f, projects: Object.fromEntries(mapOf(listOf(followFrom))(f.projects)) }
}

export const followsOf = (root: string): Follow[] => readJson(file(), projects).projects[key(root)] ?? []

type Which = Pick<Follow, 'cwd' | 'number'>

const change = (root: string, { cwd, number }: Which, put: Follow[]): void =>
  updateJson(file(), projects, (all) => {
    const others = (all.projects[key(root)] ?? []).filter((one) => one.number !== number || !samePath(one.cwd, cwd))
    const next = [...others, ...put]
    if (next.length > 0) all.projects[key(root)] = next
    else delete all.projects[key(root)]
  })

export const keep = (root: string, follow: Follow): void => change(root, follow, [follow])
export const forget = (root: string, which: Which): void => change(root, which, [])
