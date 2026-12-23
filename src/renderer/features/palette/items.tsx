import type { ReactNode } from 'react'
import type { RefChoice } from '../../../core/worktree_create'
import type { WorkspaceList } from '../../../shared/app'
import type { QuickOpenList } from '../../../shared/files'
import type { JumpShell, JumpTree } from '../../../shared/palette'
import type { PluginAbout, PluginOffers } from '../../../shared/plugins'
import { type CommandId, SHORTCUTS } from '../../../shared/shortcuts'
import { flat, type Work, WORK_GROUPS } from '../../../shared/work'
import { showChord } from '../../../shared/chord'
import type { IconName } from '../../kit/icon'
import { StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { chordsOf, currentOverrides, isOffered, MAC, runCommand } from '../../lib/commands'
import { inEnglish, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { currentPage, type GitView, goTo, goToPlace, type HomeView, type MainPlace, openOverlay, type Page, useNav } from '../../lib/nav'
import { openFile } from '../code/code_state'
import { VIEWS as PLAN_VIEWS } from '../plan/views'
import { startAction } from '../plugins/plugin_menu'
import { findSettings } from '../settings/search'
import { SECTIONS } from '../settings/sections'
import { nameOf as shellName } from '../terminals/leaves'
import { activate } from '../terminals/place'
import { openWork, saying, speaker } from '../work/work'
import { openFolder, switchTo } from '../workspaces/workspaces'
import { openTree } from '../worktrees/open_tree'
import { fit, type Ranked } from './rank'

export type Group = 'sessions' | 'terminals' | 'recent' | 'suggested' | 'places' | 'commands' | 'plugins' | 'files' | 'trees' | 'branches' | 'new' | 'projects' | 'settings' | 'help'

export interface Item extends Ranked {
  group: Group
  /** The project it is in, for the filter by project. */
  root?: string
  icon?: IconName
  lead?: ReactNode
  /** Beside the name: where it is, what it does now. */
  detail?: string
  keys?: string
  /** It types this instead of doing something. */
  types?: string
  run: () => unknown
}

export const PREFIXES = [
  { sign: '>', what: 'commands' }, { sign: '@', what: 'sessions' }, { sign: '/', what: 'files' }, { sign: '#', what: 'trees' }, { sign: ':', what: 'settings' }
] as const
export type Mode = (typeof PREFIXES)[number]['what'] | 'all' | 'help'

/** A sign in front says what is looked for. */
export function readQuery(text: string): { mode: Mode; query: string } {
  if (text.startsWith('?')) return { mode: 'help', query: '' }
  const prefix = PREFIXES.find(({ sign }) => text.startsWith(sign))
  return prefix ? { mode: prefix.what, query: text.slice(1).trimStart() } : { mode: 'all', query: text }
}

export const helpItems = (): Item[] => PREFIXES.map(({ sign, what }) => ({ id: `help ${what}`, group: 'help', name: t(`palette.only.${what}`), lead: <kbd>{sign}</kbd>, types: sign, run: () => {} }))

/** The most urgent session first. */
export const sessionItems = (work: readonly Work[], projectOf: (root: string) => string): Item[] =>
  flat(work).toSorted((a, b) => WORK_GROUPS.indexOf(a.group) - WORK_GROUPS.indexOf(b.group) || b.since - a.since).map((one) => ({
    id: `session ${one.root} ${one.id}`, group: 'sessions', root: one.root, name: one.title, about: [projectOf(one.root), one.branch, one.agent, one.role].filter(Boolean).join(' '),
    detail: [projectOf(one.root), saying(speaker(one))].filter(Boolean).join(' · '), lead: <StatusDot status={one.status} />, run: () => openWork(one)
  }))

const PLACES: Record<MainPlace, IconName> = { home: 'house', plan: 'list-checks', code: 'code', git: 'git-branch', terminals: 'square-terminal' }
export const placeItems = (): Item[] => (Object.keys(PLACES) as MainPlace[]).map((place) => ({
  id: `place ${place}`, group: 'places', icon: PLACES[place], name: t(`place.${place}`), about: inEnglish(`place.${place}`), run: () => goToPlace(place)
}))

const HOME_VIEWS: readonly { id: HomeView; icon: IconName }[] = [{ id: 'board', icon: 'square-kanban' }, { id: 'activity', icon: 'activity' }, { id: 'history', icon: 'clock' }, { id: 'automations', icon: 'repeat' }]
const GIT_VIEWS: readonly { id: GitView; icon: IconName; label: string }[] = [
  { id: 'changes', icon: 'file-diff', label: 'git.changes' }, { id: 'history', icon: 'git-commit-horizontal', label: 'git.history' }, { id: 'pulls', icon: 'git-pull-request', label: 'git.pulls' },
  { id: 'issues', icon: 'circle-dot', label: 'git.issues' }, { id: 'ci', icon: 'circle-check', label: 'git.ci' }
]
/** The views of the places, for somebody who types "diagrams". */
export function viewItems(): Item[] {
  const item = (page: Page & { view: string }, icon: IconName, label: string): Item => ({
    id: `place ${page.place}/${page.view}`, group: 'places', icon, name: t(label), detail: t(`place.${page.place}`), about: `${inEnglish(label)} ${inEnglish(`place.${page.place}`)}`, run: () => goTo(page)
  })
  return [
    ...HOME_VIEWS.map(({ id, icon }) => item({ place: 'home', view: id }, icon, `home.view.${id}`)), ...PLAN_VIEWS.map(({ id, icon }) => item({ place: 'plan', view: id }, icon, `plan.view.${id}`)),
    ...GIT_VIEWS.map(({ id, icon, label }) => item({ place: 'git', view: id }, icon, label))
  ]
}

const showShell = (root: string, id: string): void => {
  activate(root, id)
  goTo({ place: 'terminals', shell: id }, root)
}
export const shellItems = (shells: readonly JumpShell[], projectOf: (root: string) => string): Item[] => shells.map(({ root, shell }) => ({
  id: `terminal ${root} ${shell.id}`, group: 'terminals', root, icon: 'terminal', name: shellName(shell), about: `${projectOf(root)} ${shell.folder}`, detail: shell.folder, run: () => showShell(root, shell.id)
}))

/** What the user looks at, for a plugin that is called now. */
function shownNow(root: string | null): PluginAbout {
  const page = currentPage()
  return { root, run: page.place === 'task' ? page.run : null, shell: page.place === 'terminals' ? page.shell : null }
}
/** What plugins of the user can do. An action that wants selected text is offered where text is selected. */
export const pluginItems = ({ actions, panes }: PluginOffers, root: string | null): Item[] => [
  ...actions.filter(({ contexts }) => contexts.length === 0 || contexts.some((where) => where !== 'selection')).map((action): Item => ({
    id: `plugin ${action.id}`, group: 'plugins', icon: 'puzzle', name: action.title, about: action.plugin, detail: action.plugin, run: () => void startAction(action, shownNow(root), 'palette')
  })),
  ...(root === null ? [] : panes.map(({ plugin_id, id, title, plugin }): Item => ({
    id: `plugin pane ${plugin_id} ${id}`, group: 'plugins', icon: 'square-terminal', name: t('palette.plugin_pane', { title }), about: plugin, detail: plugin, run: () => attempt(async () => showShell(root, (await api.plugins.openPane(plugin_id, id, shownNow(root))).id))
  })))
]

/** Symbols of the commands that are used most; the others stand without one. */
const ICONS: Partial<Record<CommandId, IconName>> = {
  'task.new': 'plus', 'session.new': 'square-terminal', 'worktree.new': 'folder-git-2', 'terminal.new': 'terminal', 'app.openFolder': 'folder-open', 'app.settings': 'settings', 'app.keymap': 'keyboard', 'editor.quickOpen': 'file', 'editor.findInFiles': 'folder-search',
  'app.theme': 'moon', 'app.ports': 'plug', 'app.resources': 'activity', 'app.checkForUpdates': 'download', 'app.whatsNew': 'sparkles', 'inbox.toggle': 'inbox', 'notifications.toggle': 'bell',
  'voice.dictate': 'mic', 'app.emulator': 'smartphone', 'computer.allow': 'monitor-check', 'computer.stop': 'monitor-off', 'page.popOut': 'app-window', 'tabs.popOut': 'app-window', 'agents.popOut': 'app-window'
}
/** The commands that can run now. To be asked before the palette is open: the page under a dialog offers nothing. */
export const offeredCommands = (): ReadonlySet<CommandId> => new Set(SHORTCUTS.flatMap(({ id }) => (id !== 'app.palette' && id !== 'worktree.jump' && isOffered(id) ? id : [])))
export function commandItems(offered: ReadonlySet<CommandId>): Item[] {
  const own = currentOverrides().custom.map(({ chord, label }, i): Item => ({ id: `own ${label}`, group: 'commands', icon: 'command', name: label, keys: showChord(chord, MAC), run: () => runCommand('custom.run', i) }))
  const all = SHORTCUTS.filter(({ id }) => offered.has(id)).map(({ id, label }): Item => {
    const [chord] = chordsOf(id)
    return { id: `command ${id}`, group: 'commands', icon: ICONS[id] ?? 'chevron-right', name: t(label), about: inEnglish(label), keys: chord && showChord(chord, MAC), run: () => runCommand(id) }
  })
  return [...all, ...own]
}
export const SUGGESTED: readonly string[] = (['task.new', 'worktree.new', 'editor.quickOpen', 'editor.findInFiles', 'app.openFolder', 'app.settings'] satisfies CommandId[]).map((id) => `command ${id}`)

export const projectItems = ({ open, recent }: WorkspaceList, now: string | null, nameOf: (root: string, name: string) => string): Item[] => [
  ...open.filter(({ root }) => root !== now).map(({ root, name }): Item => ({ id: `project ${root}`, group: 'projects', icon: 'folder', name: nameOf(root, name), about: root, detail: t('palette.project_open'), run: () => switchTo(root) })),
  ...recent.map(({ path, name, shown }): Item => ({ id: `project ${path}`, group: 'projects', icon: 'folder-open', name: nameOf(path, name), about: shown, detail: shown, run: () => openFolder(path) }))
]

/**
 * Files as they were found for `asked`. While the next list is on its way, those of the last one that fit what is typed now. `loose`: also
 * those whose folders only have the letters, which would be noise among everything else.
 */
export const fileItems = (root: string, { files, ignored }: QuickOpenList, asked: string, query: string, loose: boolean): Item[] => [...files, ...ignored].flatMap((path) => {
  const cut = path.lastIndexOf('/') + 1
  const name = path.slice(cut)
  const stem = name.replace(/(?<=.)\.[^.]*$/, '')
  const fits = query && fit(query, stem) === 0 ? 0 : (fit(query, name, path) ?? (loose && asked === query ? 7 : null))
  return fits === null ? [] : [{ id: `file ${root} ${path}`, group: 'files', root, icon: 'file', name, detail: path.slice(0, cut), fits, run: () => (openFile(root, path, { keep: true, focus: true }), goTo(useNav.getState().last[`code ${root}`] ?? { place: 'code' }, root)) }]
})

const settingItem = (section: string, row: string | null, label: string, fits?: number): Item => ({
  id: `setting ${section} ${row ?? ''}`, group: 'settings', icon: 'settings', name: label, detail: row === null ? undefined : t(`settings.${section}`), fits, run: () => openOverlay('settings', { section, row: row ?? undefined })
})
/** The settings with these words; without any, the pages. */
export const settingItems = (query: string): Item[] => (query.trim()
  ? findSettings(query).map(({ section, row, label }) => settingItem(section, row, label, fit(query, label) ?? 5))
  : SECTIONS.map(({ id }) => settingItem(id, null, t(`settings.${id}`))))

/** The checkouts of the open projects, those somebody went to last first. */
export const treeItems = (trees: readonly JumpTree[], work: readonly Work[], here: string | null, several: boolean): Item[] =>
  trees.toSorted((a, b) => b.focused_at - a.focused_at || Number(b.root === here) - Number(a.root === here)).map((tree) => ({
    id: `tree ${tree.root} ${tree.path}`, group: 'trees', root: tree.root, icon: tree.is_main ? 'folder' : 'folder-git-2', name: tree.is_main ? tree.project : tree.name,
    about: `${tree.project}/${tree.name} ${tree.branch ?? ''} ${tree.pull === null ? '' : `#${tree.pull}`}`,
    detail: [several && !tree.is_main && tree.project, tree.branch !== tree.name && tree.branch, tree.pull !== null && `#${tree.pull}`].filter(Boolean).join(' · '), run: () => openTree(tree.root, tree.path, work)
  }))

const create = (root: string, id: string, name: string, icon: IconName, options: { name?: string; from?: string; pr?: number }, group: Group = 'new', detail?: string): Item =>
  ({ id, group, root, icon, name, detail, fits: 6, run: () => openOverlay('worktree', { root, create: options }) })

/** Branches that have no checkout: one is made. */
export const branchItems = (root: string, branches: readonly RefChoice[], trees: readonly JumpTree[], query: string): Item[] =>
  branches.filter(({ name, kind }) => kind !== 'commit' && !trees.some(({ branch }) => branch === name)).map(({ name }) => ({ ...create(root, `branch ${name}`, name, 'git-branch', { from: name }, 'branches', t('palette.branch_opens')), fits: fit(query, name) ?? 5 }))

/** What can be made of what was typed. */
export function newTreeItems(root: string, query: string, trees: readonly JumpTree[], pull: number | null): Item[] {
  const name = query.trim()
  if (!name) return []
  if (pull !== null) return [create(root, 'new pull', t('palette.new_from_pull', { n: pull }), 'git-pull-request', { pr: pull })]
  return trees.some((tree) => tree.name.toLocaleLowerCase() === name.toLocaleLowerCase()) ? [] : [create(root, 'new tree', t('jump.create', { name }), 'plus', { name })]
}
