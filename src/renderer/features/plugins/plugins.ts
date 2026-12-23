import { create } from 'zustand'
import type { PreviewLine } from '../../../core/plugins/manifest'
import type { PluginInfo, PluginList, SkillInfo, SkillRow, Switch } from '../../../shared/plugins'
import { whole } from '../../lib/format'
import { currentLocale, inEnglish, t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'

/** Names a plugin: a project can bring one with the id of an installed one. */
export type PluginRef = Pick<PluginInfo, 'id' | 'from'>

/** What agents get, for the project on screen; without one, what they get in every project. */
export const usePlugins = (root: string | null): PluginList | undefined => useLive(live.plugins.list, root ?? '')

/** One of Cosmo's own in the user's language. What a newer catalogue says differently is shown as it says it. */
const inTheirLanguage = (key: string, own: string): string => (inEnglish(key) === own ? t(key) : own)
export const nameOf = ({ id, from, name }: PluginInfo): string => from === 'cosmo' ? inTheirLanguage(`plugins.own.${id}`, name) : name
export const aboutOf = ({ id, from, description }: PluginInfo): string => (from === 'cosmo' ? inTheirLanguage(`plugins.own.${id}.about`, description) : description) || t('plugins.no_description')

/** What a skill is for. One of Cosmo's own says it in a few words; its description is written for the agent that has to choose. */
export function skillAbout({ name, description, short }: SkillInfo): string {
  const key = `skills.own.${name}`
  if (inEnglish(key) !== short) return description || t('plugins.no_description')
  const text = t(key)
  return text[0]!.toLocaleUpperCase(currentLocale()) + text.slice(1)
}

/** Whether agents of the open project get it. */
export const isOn = ({ on, off_here }: Switch): boolean => on && !off_here
/** A line of its own, so it begins as a sentence does. */
const inWords = (...parts: (string | false)[]): string => parts.filter(Boolean).join(' · ').replace(/^./u, (first) => first.toLocaleUpperCase(currentLocale()))

/** An estimate shows no more digits than it is good for. */
export const tokens = (n: number): string => whole(n < 100 ? n : Number(n.toPrecision(2)))

/** What a plugin adds to every session, and what of it is off. */
export function costOf(plugin: PluginInfo): string {
  if (!plugin.on || plugin.problem || plugin.skills.length === 0) return ''
  const on = plugin.skills.filter(isOn)
  const line = plugin.off_here ? 0 : on.reduce((sum, skill) => sum + skill.tokens.line, 0)
  return inWords(
    plugin.off_here ? t('plugins.off_here') : on.length < plugin.skills.length && t('plugins.skills_on', { on: on.length, all: plugin.skills.length }),
    line > 0 && t('plugins.cost', { n: tokens(line) })
  )
}

/** What a text costs an agent that opens it. */
export const costWhenOpened = (n: number): string => inWords(t('skills.cost', { n: tokens(n) }))

/** What a skill costs, and whether it is off here. */
export const skillCost = (skill: SkillRow): string => inWords(skill.on && skill.off_here && t('plugins.off_here'), t('skills.cost', { n: tokens(skill.tokens.text) }))

/** When a plugin runs a command. */
export function whenText({ kind, name, title }: PreviewLine): string {
  if (title) return title
  if (kind === 'startup') return t('plugins.preview_startup')
  if (kind === 'build') return t('plugins.preview_build', { name })
  return t('plugins.on_event', { event: name })
}

/** A skill as it is being written. */
export interface SkillDraft {
  name: string
  description: string
  body: string
}

/** What was written and not saved, by project and skill: closing the settings loses nothing. */
const useDrafts = create<Record<string, SkillDraft | undefined>>(() => ({}))
const keyOf = (root: string, name: string | null): string => `${root}\n${name ?? ''}`
export const useDraft = (root: string, name: string | null): [SkillDraft | undefined, (draft: SkillDraft | undefined) => void] =>
  [useDrafts((drafts) => drafts[keyOf(root, name)]), (draft) => useDrafts.setState({ [keyOf(root, name)]: draft })]
