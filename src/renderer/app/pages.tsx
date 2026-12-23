import type { ComponentType } from 'react'
import type { WorkspaceInfo } from '../../shared/app'
import { Home } from '../features/home/home'
import { Elsewhere } from '../features/pop_outs/elsewhere'
import { usePopOut } from '../features/pop_outs/pop_outs'
import { Tip } from '../features/tips/tip'
import { Boundary } from '../kit/boundary'
import { ALONE } from '../lib/alone'
import { t } from '../lib/i18n'
import { later } from '../lib/later'
import { type Page, type Place, usePage } from '../lib/nav'
import styles from './frame.module.css'
import { PageHead } from './page_head'

/** What every page gets: the workspace on screen, and the page with its options. */
export interface PageProps<P extends Place> {
  workspace: WorkspaceInfo
  page: Extract<Page, { place: P }>
}

const MissionPage = later(() => import('../features/missions/mission_page'))
const TaskPage = later(async () => ({ default: (await import('../features/task/task')).TaskPage }))
const TerminalsPage = later(() => import('../features/terminals/terminals_page'))
const CodePage = later(() => import('../features/code/code_page'))
const GitPage = later(() => import('../features/git/git_page'))
const PlanPage = later(async () => ({ default: (await import('../features/plan/plan')).PlanPage }))
// Ready once the window has nothing else to do, those opened most first. A window with one page alone never needs the others.
if (!ALONE) for (const { preload } of [TaskPage, CodePage, GitPage, PlanPage, TerminalsPage, MissionPage]) requestIdleCallback(preload)

/** The pages, each loaded when it is first shown; only Home is there from the start. */
export const PAGES: { [P in Place]?: ComponentType<PageProps<P>> } = { home: Home, code: CodePage, task: TaskPage, mission: MissionPage, git: GitPage, plan: PlanPage, terminals: TerminalsPage }

/** The page on screen. Another workspace has pages of its own, so nothing of one shows in the other. */
export function PageOnScreen({ workspace }: { workspace: WorkspaceInfo }) {
  const page = usePage()
  // Home stays: it is where the others are found.
  const isOut = usePopOut(workspace.root, page) !== undefined && page.place !== 'home'
  const View = PAGES[page.place] as ComponentType<PageProps<Place>> | undefined
  return (
    <main className={styles.sheet} key={`${page.place} ${workspace.root}`}>
      <Boundary part={page.place}>
        {isOut ? <Elsewhere root={workspace.root} page={page} /> : View ? <View workspace={workspace} page={page as never} /> : <PageHead title={t(`place.${page.place}`)} />}
        {page.place === 'home' && <Tip root={workspace.root} />}
      </Boundary>
    </main>
  )
}
