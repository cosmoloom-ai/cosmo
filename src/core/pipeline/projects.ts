/** The projects of a workspace the architecture step draws for, and what kind of project each is. */

import type { Preset } from '../manifest/catalog'
import { type Manifest, freeId, load } from '../manifest'
import { type Suggestion, detect } from '../manifest/scan'
import { slug } from '../model'
import type { Store } from '../store'
import { type PipelineState, state } from './state'
import { ProjectType } from './steps'

export interface ProjectScope {
  id: string
  name: string
  /** Its folders, from the workspace's root on. */
  paths: string[]
  ptype: ProjectType
}

/** The manifest's projects, else those `detected` in the folders. A single one is the workspace itself: none are listed. */
export function scopesFrom(m: Manifest, st: PipelineState, detected: readonly Suggestion[]): ProjectScope[] {
  const taken: string[] = []
  const projects = m.projects.length
    ? m.projects.filter((p) => p.id)
    : detected.map((s) => {
        const id = freeId(slug(s.name), taken)
        taken.push(id)
        return { id, name: s.name, paths: [s.path], presets: s.presets }
      })
  if (projects.length < 2) return []
  return projects.map(({ id, name, paths, presets }) => ({ id, name, paths, ptype: st.projects.get(id)?.project_type ?? typeOf(presets) }))
}

const typeOf = ([preset]: readonly Preset[]): ProjectType => (preset ? ProjectType.fromPreset(preset) : 'web_app')

/** The projects of a workspace; its folders are only looked through when the manifest names none. */
export async function projectScopes(store: Store, root: string): Promise<ProjectScope[]> {
  const m = load(store)
  return scopesFrom(m, state(store), m.projects.length ? [] : (await detect(root, () => false)).projects)
}

/** What the workspace is: the user's choice, else the manifest's first preset, else what the files say, else a web app. */
export async function projectType(store: Store, root: string): Promise<ProjectType> {
  const chosen = state(store).project_type
  if (chosen) return chosen
  const m = load(store)
  const presets = [m, ...m.projects].flatMap((scope) => scope.presets)
  if (presets.length) return typeOf(presets)
  const found = await detect(root, () => false)
  return typeOf([found.root, ...found.projects.map((p) => p.presets)].flat())
}
