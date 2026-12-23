/** The icon of a node among the imported packs, by what its `data` names. */

import { isContainer } from '../graph'
import { expandKeys, GENERIC, keyTokens, nameKey, serviceCandidates, shorterNames } from '../icon_names'
import type { Node, NodeData } from '../model'
import { nameFromStem } from './names'
import { ICON_KINDS, type IconEntry, type Pack, type PackIndex } from './types'

/** A pack's icons by their names. */
interface Lookup {
  byStem: Map<string, IconEntry>
  /** Services before resources, groups and categories. */
  byKey: Map<string, IconEntry[]>
  words: { icon: IconEntry; names: Set<string>[] }[]
  /** Answers given before. */
  known: Map<string, IconEntry | null>
}

const rank = (icon: IconEntry): number => ICON_KINDS.indexOf(icon.kind)

const lookups = new WeakMap<PackIndex, Lookup>()

function lookupOf(index: PackIndex): Lookup {
  let lookup = lookups.get(index)
  if (lookup) return lookup
  lookup = { byStem: new Map(), byKey: new Map(), words: [], known: new Map() }
  for (const icon of index.icons.toSorted((a, b) => rank(a) - rank(b))) {
    const stem = icon.stem.toLowerCase()
    if (!lookup.byStem.has(stem)) lookup.byStem.set(stem, icon)
    const names = [icon.name, ...(icon.alt ?? [])]
    for (const key of new Set(names.map(nameKey))) {
      if (!key) continue
      const list = lookup.byKey.get(key)
      if (list) list.push(icon)
      else lookup.byKey.set(key, [icon])
    }
    if (icon.kind !== 'category') lookup.words.push({ icon, names: names.map((n) => new Set(keyTokens(n))) })
  }
  lookups.set(index, lookup)
  return lookup
}

/** Names of the AWS icons for frames, by `data.scope`. */
const AWS_GROUPS: Record<string, string[]> = {
  cloud: ['AWS Cloud logo', 'AWS Cloud'],
  account: ['AWS Account'],
  region: ['Region'],
  vpc: ['Virtual private cloud VPC'],
  'on-prem': ['Corporate data center'],
}

function groupNames({ provider, scope, exposure }: NodeData): string[] {
  if (provider !== 'aws' || !scope) return []
  if (scope === 'subnet') return [exposure === 'public' ? 'Public subnet' : 'Private subnet']
  return AWS_GROUPS[scope] ?? []
}

function find(pack: Lookup, data: NodeData, frame: boolean): IconEntry | null {
  const pick = (key: string): IconEntry | undefined => {
    const list = pack.byKey.get(key)
    return (frame && list?.find((i) => i.kind === 'group')) || list?.[0]
  }
  if (data.icon) {
    const stem = data.icon.trim().replace(/\.(svg|png)$/i, '')
    const icon = pack.byStem.get(stem.toLowerCase()) ?? pick(nameKey(nameFromStem(stem)))
    if (icon) return icon
  }
  if (frame) {
    for (const name of groupNames(data)) {
      const icon = pack.byKey.get(nameKey(name))?.find((i) => i.kind === 'group')
      if (icon) return icon
    }
  }
  if (!data.service?.trim()) return null

  const named = (name: string): IconEntry | undefined => {
    for (const key of expandKeys(data.provider!, name)) {
      const icon = GENERIC.has(key) ? undefined : pick(key)
      if (icon) return icon
    }
    return undefined
  }
  const { exact, loose } = serviceCandidates(data.service)
  for (const name of [...exact, ...loose]) {
    const icon = named(name)
    if (icon) return icon
  }
  for (const name of exact) {
    for (const shorter of shorterNames(name)) {
      if (keyTokens(shorter).every((word) => GENERIC.has(word))) break
      const icon = named(shorter)
      if (icon) return icon
    }
  }
  for (const name of exact) {
    const icon = closest(pack, keyTokens(name))
    if (icon) return icon
  }
  return null
}

const isPartOf = (some: ReadonlySet<string>, all: ReadonlySet<string>): boolean => some.size <= all.size && [...some].every((word) => all.has(word))

/** The icon that shares the most words with a name: all of the wanted ones, or else all of its own. */
function closest(pack: Lookup, wanted: string[]): IconEntry | null {
  if (wanted.every((word) => GENERIC.has(word) || word.length < 3)) return null
  const want = new Set(wanted)
  let best: IconEntry | null = null
  let least = Infinity
  for (const { icon, names } of pack.words) {
    for (const have of names) {
      let extra: number
      if (isPartOf(want, have)) extra = have.size - want.size
      else if (have.size > 1 && isPartOf(have, want) && [...have].some((word) => !GENERIC.has(word))) extra = 2 * (want.size - have.size) + 1
      else continue
      extra += rank(icon) / 2
      if (extra < least) {
        best = icon
        least = extra
      }
    }
  }
  return best
}

/** The file of the pack icon of a node, from the newest pack that has one. `packs` newest first, as they are listed. */
export function resolve(packs: readonly Pack[], n: Node): string | null {
  const { provider, service, icon, scope, exposure } = n.data
  if (!provider) return null
  const frame = isContainer(n)
  const question = JSON.stringify([service, icon, frame, scope, exposure])
  for (const { index, dir } of packs) {
    if (index.provider !== provider) continue
    const pack = lookupOf(index)
    let found = pack.known.get(question)
    if (found === undefined) pack.known.set(question, (found = find(pack, n.data, frame)))
    if (found) return `${dir}/${found.file}`
  }
  return null
}
