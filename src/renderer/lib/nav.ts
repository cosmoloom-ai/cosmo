import { create } from 'zustand'
import type { LaunchPlace } from '../../shared/launch'
import type { Page, Place } from '../../shared/page'
import { popKey } from '../../shared/pop_outs'
import type { NewTree } from '../../shared/worktrees'
import { ALONE } from './alone'
import { api } from './ipc'

export type { GitView, HomeView, Page, Place, PlanView } from '../../shared/page'

/** What a task was made from; it is shown until it is taken away. */
export interface LaunchSource {
  kind: 'task' | 'issue' | 'pull'
  id: string
  /** `#42`; empty for a task of the plan. */
  label: string
  title: string
  url: string | null
  /** The text it put into the brief: while that is all there is, another choice takes its place. */
  text: string
  /** Where it is worked on: the branch of a pull request. */
  place?: LaunchPlace
}

/** What the New task window opens with. */
export interface LaunchOptions {
  prefill?: string
  /** An issue or a pull request it is for: its text is the brief, and its address stays with the task. */
  source?: LaunchSource
  /** A plain session: no task brief, the text may be empty. */
  session?: boolean
  agent?: string
  crew?: string
  /** In another project than the one on screen. */
  root?: string
  /** Run in this folder (a worktree) instead of choosing one. */
  cwd?: string
  /** Stay on the current page once it runs. */
  stay?: boolean
}

/** Dialogs over the window, one at a time, with what each opens with. */
export interface Overlays {
  palette: { query?: string }
  launcher: LaunchOptions
  /** At a page, and at one of its rows (its `name`). */
  settings: { section?: string; row?: string }
  crew: { id: string | null }
  /** With the form for a new one, and what it starts with. `root`: of another project than the one on screen. */
  worktree: { root?: string; /** The page for its sparse checkout, by the worktree's folder. */ sparse?: string; create?: { status?: string; name?: string; from?: string; pr?: number; issue?: NewTree['issue'] } }
  keymap: object
  inbox: object
  ports: object
  /** How agents write commit messages and repair. */
  recipes: object
  resources: object
  emulator: object
  quickOpen: object
}
export type OverlayKind = keyof Overlays
export type OpenOverlay = { [Kind in OverlayKind]: { kind: Kind; options: Overlays[Kind] } }[OverlayKind]

interface Nav {
  /** The workspace on screen, by its folder. */
  root: string | null
  /** Where each open workspace was left. */
  pages: Readonly<Record<string, Page>>
  /** The last page of each place in each workspace: going back to a place finds it as it was. */
  last: Readonly<Record<string, Page>>
  overlay: OpenOverlay | null
  notices: boolean
}

const FIRST: Record<Exclude<Place, 'task' | 'mission'>, Page> = {
  home: { place: 'home', view: 'now' }, plan: { place: 'plan', view: 'overview' }, code: { place: 'code' }, git: { place: 'git', view: 'changes' }, terminals: { place: 'terminals', shell: null }
}
export type MainPlace = keyof typeof FIRST

export const useNav = create<Nav>(() => ({ root: ALONE?.root ?? null, pages: ALONE ? { [ALONE.root]: ALONE.page } : {}, last: {}, overlay: null, notices: false }))

/** The page on screen. A project that was just opened has none of its own yet and shows Home. */
export const pageOf = ({ root, pages }: Pick<Nav, 'root' | 'pages'>): Page => (root && pages[root]) || FIRST.home
export const useRoot = (): string | null => useNav((nav) => nav.root)
export const usePage = (): Page => useNav(pageOf)
export const currentPage = (): Page => pageOf(useNav.getState())

/** A window with one page alone keeps to it; the terminals of a workspace are one page. */
const leaves = (page: Page, root: string): boolean =>
  ALONE !== null && popKey(root, page) !== popKey(ALONE.root, currentPage()) && !(page.place === 'terminals' && root === ALONE.root && ALONE.page.place === 'terminals' && ALONE.page.shell === null)

/** Shows a page, in the workspace on screen or in another one that is open. What a window alone does not show opens in the main one. */
export function goTo(page: Page, root = useNav.getState().root): void {
  if (root && leaves(page, root)) return void api.popOuts.showInMain(root, page)
  if (root) useNav.setState((nav) => ({ root, pages: { ...nav.pages, [root]: page }, last: { ...nav.last, [`${page.place} ${root}`]: page }, overlay: null }))
}
/** Goes to a place as it was left; when it is on screen already, to its first page. */
export function goToPlace(place: MainPlace): void {
  const nav = useNav.getState()
  goTo(currentPage().place === place ? FIRST[place] : (nav.last[`${place} ${nav.root}`] ?? FIRST[place]))
}
export const showWorkspace = (root: string | null): void => useNav.setState({ root, overlay: null })

export function openOverlay<Kind extends OverlayKind>(kind: Kind, options: Overlays[Kind] = {} as Overlays[Kind]): void {
  if (ALONE) return void api.popOuts.openInMain({ kind, options })
  useNav.setState({ overlay: { kind, options } as OpenOverlay })
}
export const closeOverlay = (): void => useNav.setState({ overlay: null })
/** Opens it, or closes it when it is the one that is open. */
export const toggleOverlay = (kind: OverlayKind): void => (useNav.getState().overlay?.kind === kind ? closeOverlay() : openOverlay(kind))
export const toggleNotices = (): void => useNav.setState((nav) => ({ notices: !nav.notices }))
export const closeNotices = (): void => useNav.setState({ notices: false })
