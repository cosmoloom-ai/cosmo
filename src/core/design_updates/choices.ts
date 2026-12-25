import path from 'node:path'
import { configDir } from '../config/dir'
import { key } from '../config/workspace_trust'
import { readJson, updateJson } from '../store'
import { bool, fields, mapOf } from '../util/fields'

/** What of Diagrams & Screens Cosmo can bring up to date by itself when the code changes. */
export const PARTS = ['diagrams', 'screens', 'contracts'] as const
export type Part = (typeof PARTS)[number]
export type Choices = Record<Part, boolean>

/** In Cosmo's own folder and never in the repository: what costs tokens is turned on by whoever pays for them. */
const file = (): string => path.join(configDir(), 'design-updates.json')

const choicesFrom = (raw: unknown): Choices => {
  const f = fields(raw)
  return { diagrams: bool(f.diagrams, false), screens: bool(f.screens, false), contracts: bool(f.contracts, false) }
}

/** By the project's `workspace_trust.key`. */
const projects = (raw: unknown): { projects: Record<string, Choices> } => {
  const f = fields(raw)
  return { ...f, projects: Object.fromEntries(mapOf(choicesFrom)(f.projects)) }
}

export const choicesOf = (root: string): Choices => readJson(file(), projects).projects[key(root)] ?? choicesFrom(undefined)

export function choose(root: string, part: Part, on: boolean): void {
  updateJson(file(), projects, (all) => {
    const next = { ...(all.projects[key(root)] ?? choicesFrom(undefined)), [part]: on }
    if (PARTS.some((one) => next[one])) all.projects[key(root)] = next
    else delete all.projects[key(root)]
  })
}
