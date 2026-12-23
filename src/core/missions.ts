import fs from 'node:fs'
import { Mission } from './missions/mission'
import { now } from './model'
import { logWarn, type Store } from './store'
import { reason } from './util/paths'

export { brief, goOn, reviewBrief } from './missions/brief'
export * from './missions/mission'
export { type Problem, problems } from './missions/plan'
export { aloneBy, inWords, readPlan, setPlan } from './missions/plan_file'
export * as progress from './missions/progress'

/** Missions: `.cosmo/missions/<id>.json`, a file each. The app, the planning agent and the `cosmo` command all change them under its lock. */
const DIR = 'missions'

const fileOf = (id: string): string => {
  // It becomes a path.
  if (!/^m-[a-z0-9]+$/.test(id)) throw new Error(`no mission \`${id}\``)
  return `${DIR}/${id}.json`
}

/** Every mission, the newest first. One that cannot be read does not hide the others. */
export function load(store: Store): Mission[] {
  const names = fs.existsSync(store.path(DIR)) ? fs.readdirSync(store.path(DIR)) : []
  return names
    .flatMap((name) => {
      const id = /^(m-[a-z0-9]+)\.json$/.exec(name)?.[1]
      try {
        return id ? [store.readJson(fileOf(id), Mission.from)] : []
      } catch (e) {
        logWarn(`mission ${id}: ${reason(e)}`)
        return []
      }
    })
    .sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : -1))
}

export function get(store: Store, id: string): Mission | null {
  return fs.existsSync(store.path(fileOf(id))) ? store.readJson(fileOf(id), Mission.from) : null
}

export function add(store: Store, mission: Mission): Mission {
  fs.mkdirSync(store.path(DIR), { recursive: true })
  store.writeJson(fileOf(mission.id), mission)
  return mission
}

/** Change a mission as it is on disk now. */
export function edit<R>(store: Store, id: string, change: (mission: Mission) => R): R {
  if (!get(store, id)) throw new Error(`no mission \`${id}\``)
  return store.updateJson(fileOf(id), Mission.from, (mission) => {
    const result = change(mission)
    mission.updated = now()
    return result
  })
}

export function remove(store: Store, id: string): void {
  fs.rmSync(store.path(fileOf(id)), { force: true })
}
