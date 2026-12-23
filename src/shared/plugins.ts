import type { ActionContext, PreviewLine } from '../core/plugins/manifest'
import type { Action } from '../core/skill_places'

export interface SkillInfo {
  name: string
  description: string
  /** What it is for in a few words. */
  short: string
}

/** Whether something is on, and where the user switched it off. */
export interface Switch {
  /** What its switch says: of what is there for every project, in all of them; of what is a project's own, there. */
  on: boolean
  /** On in all of them, and off in the one that is open. */
  off_here: boolean
}

/** A skill with its switch and what it costs. */
export interface SkillRow extends SkillInfo, Switch {
  /** About how many tokens: its line, which goes along with every session, and its text, which only an agent that opens it reads. */
  tokens: { line: number; text: number }
}

/** `cosmo`: ships with the app. `user`: installed or linked for every project. `project`: came with the project's files. */
export type PluginFrom = 'cosmo' | 'user' | 'project'

export interface PluginInfo extends Switch {
  id: string
  name: string
  description: string
  version: string
  from: PluginFrom
  skills: SkillRow[]
  /** Everything it can run. */
  commands: PreviewLine[]
  /** `owner/repo@ref`, for one from GitHub: it can be updated. */
  github: string | null
  folder: string | null
  /** Of one of the project: what describes it, from the project's folder. */
  file: string | null
  /** Why it does not work: its files are gone or not valid. */
  problem: string | null
}

export interface PluginList {
  /** Of Cosmo's own set; `updated`: a newer one than came with the app. */
  catalog: { version: string; updated: boolean }
  plugins: PluginInfo[]
  /** Written in the project. */
  skills: SkillRow[]
  /** About how many tokens all that is on here adds to every session. */
  tokens: number
}

export interface SkillText extends SkillInfo {
  body: string
  file: string | null
  references: { name: string; text: string; tokens: number }[]
}

/** What the user looks at when they call a plugin's command. */
export interface PluginAbout {
  root: string | null
  /** A session. */
  run?: string | null
  /** A terminal of the workspace. */
  shell?: string | null
  /** Text that is selected in it. */
  selection?: string | null
}

/** What the plugins of the user can do here, for the palette and for menus. */
export interface PluginOffers {
  /** `contexts`: where it is offered; empty: everywhere. */
  actions: { id: string; title: string; plugin: string; contexts: ActionContext[] }[]
  /** Terminals that run a plugin's program. */
  panes: { plugin_id: string; id: string; title: string; plugin: string }[]
}

/** A plugin that was fetched and checked, and waits for the user's yes. */
export interface PluginPreview {
  /** Names it in `install` and `cancel`. */
  id: number
  how: 'install' | 'update' | 'link'
  name: string
  version: string
  description: string
  github: string | null
  commit: string | null
  folder: string | null
  /** The version that is there now. */
  replaces: string | null
  warnings: string[]
  skills: SkillInfo[]
  commands: PreviewLine[]
}

/** Where skills are put: this project's folders, or those every project reads. */
export type SkillScope = 'project' | 'global'

export interface PlannedSkill {
  skill: string
  path: string
  action: Exclude<Action, 'no_change'>
}

/** What putting the skills in place would do. */
export interface SkillPlan {
  id: number
  scope: SkillScope
  places: { folder: string; agents: string[]; changes: PlannedSkill[]; same: number }[]
  /** How many changes it makes without replacing what is left alone. */
  pending: number
}

export interface SkillReport {
  written: number
  linked: number
  removed: number
  kept: number
  backed_up: number
  changed_since: number
}
