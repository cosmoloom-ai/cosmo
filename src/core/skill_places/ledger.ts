import path from 'node:path'
import { AppConfig } from '../config'
import { validName } from '../skills/skill'
import { readJson, Store, updateJson } from '../store'
import { fields, mapOf, str, strs } from '../util/fields'
import type { Scope } from './destinations'

/** What Cosmo has at a skill's place: a link, or a copy (the SHA-256 of each file). */
export type Placed = { kind: 'link' } | { kind: 'copy'; files: Map<string, string> }

interface LedgerFile {
  files: Map<string, string>
  links: Set<string>
}

/** The folder of the ledger and the backups. */
export const recordsDir = (scope: Scope, base: string): string => (scope === 'project' ? path.join(base, Store.DIR) : AppConfig.dir())

const fileOf = (scope: Scope, base: string): string => path.join(recordsDir(scope, base), 'skills-placed.json')

/** Reads the paths from `base`, also in ledgers that hold whole ones. */
const reader = (base: string) => {
  const prefix = `${slashed(base)}/`
  const short = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : key)
  return (raw: unknown): LedgerFile => {
    const file = fields(raw)
    const files = mapOf((digest) => str(digest, ''))(file.files)
    return { ...file, files: new Map([...files].map(([key, digest]) => [short(key), digest])), links: new Set(strs(file.links).map(short)) }
  }
}

const slashed = (file: string): string => file.replaceAll('\\', '/')

/**
 * What Cosmo placed, and so may replace and remove. Paths are kept from the base (the project or the home folder), so a project that is
 * moved or cloned keeps its ledger; one outside it (an agent's folder moved by a variable) stays whole.
 */
export class Ledger {
  private constructor(
    private readonly base: string,
    private readonly placed: LedgerFile,
  ) {}

  static read = (scope: Scope, base: string): Ledger => new Ledger(base, readJson(fileOf(scope, base), reader(base)))

  isEmpty = (): boolean => this.placed.files.size + this.placed.links.size === 0

  hasLink = (place: string): boolean => this.placed.links.has(keyOf(this.base, place))

  /** The files Cosmo put into `place`, with what they held. */
  filesIn(place: string): Map<string, string> {
    const prefix = `${keyOf(this.base, place)}/`
    return new Map([...this.placed.files].filter(([key]) => key.startsWith(prefix)).map(([key, digest]) => [key.slice(prefix.length), digest]))
  }

  /**
   * The names of the skills placed in the folder `root`. A project's ledger comes with its repository, so only what can name a folder
   * right inside `root` counts.
   */
  namesIn(root: string): Set<string> {
    const prefix = `${keyOf(this.base, root)}/`
    const keys = [...this.placed.files.keys(), ...this.placed.links].filter((key) => key.startsWith(prefix))
    return new Set(keys.map((key) => key.slice(prefix.length).split('/')[0]!).filter(validName))
  }

  /** Write down what is at each place now (null: nothing of Cosmo's); what other places have stays. */
  static record(scope: Scope, base: string, changes: ReadonlyMap<string, Placed | null>): void {
    if (!changes.size) return
    updateJson(fileOf(scope, base), reader(base), (ledger) => {
      for (const [place, placed] of changes) {
        const key = keyOf(base, place)
        ledger.links.delete(key)
        for (const file of ledger.files.keys()) if (file.startsWith(`${key}/`)) ledger.files.delete(file)
        if (placed?.kind === 'link') ledger.links.add(key)
        if (placed?.kind === 'copy') for (const [file, digest] of placed.files) ledger.files.set(`${key}/${file}`, digest)
      }
      // In order, so that a repository's ledger changes only where something changed.
      ledger.files = new Map([...ledger.files].sort(([a], [b]) => (a < b ? -1 : 1)))
      ledger.links = new Set([...ledger.links].sort())
    })
  }
}

function keyOf(base: string, place: string): string {
  const inside = path.relative(base, place)
  return slashed(inside.startsWith('..') || path.isAbsolute(inside) ? place : inside)
}
