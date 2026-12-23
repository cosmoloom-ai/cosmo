import type { Platform, Preset, RuleChoice } from '../core/manifest'
import type { Standing } from '../core/orchestrator'

export type { Level, Platform, Preset, RuleChoice } from '../core/manifest'

/** Where rules apply: the workspace (id null; everything outside its projects), or one of its projects. */
export interface ManifestScope {
  id: string | null
  name: string
  /** Folders from the workspace on. */
  paths: string[]
  /** Free text agents get with the rules. */
  note: string
  presets: Preset[]
  /** By rule code; a rule that is missing is off. */
  rules: Record<string, RuleChoice>
}

export interface ManifestInfo {
  in_use: boolean
  /** The workspace, then its projects. */
  scopes: ManifestScope[]
  platforms: Platform[]
}

/** A project found in the folders of the workspace. */
export interface FoundProject {
  path: string
  name: string
  presets: Preset[]
  /** The files that led to it. */
  markers: string[]
}

/** What agents are told besides their task. */
export interface Told {
  parts: Standing[]
  /** The files agents read by themselves. `linked`: Cosmo's part is in it. */
  files: { name: string; there: boolean; linked: boolean }[]
}
