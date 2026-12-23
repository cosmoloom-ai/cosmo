import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, type Store, updateJson } from '../store'
import { bool, fields, mapOf, strs } from '../util/fields'

/**
 * What the user switched off, for every project (`plugins/off.json` in Cosmo's settings folder) or for one (`.cosmo/plugins.json`). Off in
 * either is off: a repository cannot switch something on again that the user does not want.
 *
 * A skill has a switch of its own, beside that of its plugin. Each that is on is a line in what every agent reads first, and is paid for
 * with every session.
 */
export type Switched = 'plugins' | 'skills'

const FILE = 'plugins.json'
const flags = mapOf((on) => bool(on))
const Here = {
  from(raw: unknown): Record<Switched, Map<string, boolean>> {
    const f = fields(raw)
    // `enabled` is from before skills had a switch.
    return { plugins: flags(f.enabled), skills: flags(f.skills) }
  }
}
const Everywhere = {
  from(raw: unknown): Record<Switched, string[]> {
    const f = fields(raw)
    return { plugins: strs(f.plugins), skills: strs(f.skills) }
  }
}

const everywhereFile = (): string => path.join(configDir(), 'plugins', 'off.json')

export class Switches {
  private readonly off = readJson(everywhereFile(), Everywhere.from)
  private readonly here: ReturnType<typeof Here.from> | null

  /** `store`: of the project; null: only what holds for every one. */
  constructor(store: Store | null) {
    this.here = store && store.readJson(FILE, Here.from)
  }

  isOffEverywhere = (kind: Switched, id: string): boolean => this.off[kind].includes(id)
  /** What the user chose in this project; undefined: nothing. */
  chosenHere = (kind: Switched, id: string): boolean | undefined => this.here?.[kind].get(id)
  /** `usual`: what counts when the user said nothing. */
  isOn = (kind: Switched, id: string, usual = true): boolean => !this.isOffEverywhere(kind, id) && (this.chosenHere(kind, id) ?? usual)
}

/** `store`: only in this project; null: in every one. */
export function setOn(store: Store | null, kind: Switched, ids: readonly string[], on: boolean): void {
  if (store) {
    const field = kind === 'plugins' ? 'enabled' : 'skills'
    store.updateJson(FILE, (raw) => ({ ...fields(raw) }), (file) => {
      file[field] = { ...fields(file[field]), ...Object.fromEntries(ids.map((id) => [id, on])) }
    })
    return
  }
  updateJson(everywhereFile(), Everywhere.from, (off) => {
    const others = off[kind].filter((id) => !ids.includes(id))
    off[kind] = on ? others : [...others, ...ids].sort()
  })
}
