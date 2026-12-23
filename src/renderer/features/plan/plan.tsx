import { lazy, type ReactNode, Suspense } from 'react'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { Segments } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { goTo, type PlanView } from '../../lib/nav'
import { Overview } from './overview/overview'
import styles from './plan.module.css'
import { VIEWS } from './views'

const Tasks = lazy(() => import('./tasks/tasks').then(({ Tasks: View }) => ({ default: View })))
const Diagrams = lazy(() => import('../diagrams/diagrams').then(({ Diagrams: View }) => ({ default: View })))
const Contracts = lazy(() => import('./contracts/contracts').then(({ Contracts: View }) => ({ default: View })))
const Screens = lazy(() => import('./screens/screens').then(({ Screens: View }) => ({ default: View })))
const Manifest = lazy(() => import('./manifest/manifest').then(({ Manifest: View }) => ({ default: View })))
const Notes = lazy(() => import('./notes/notes').then(({ Notes: View }) => ({ default: View })))

/** What every view of Plan gets. `head`: the switch between the views, first in its `PageHead`. */
export interface ViewProps {
  root: string
  item?: string
  head: ReactNode
}

/** Plan: the way from an idea to running agents, and what the agents know of the project. */
export function PlanPage({ workspace: { root }, page: { view, item } }: PageProps<'plan'>) {
  const head = <ViewSwitch view={view} />
  const props: ViewProps = { root, item, head }
  return (
    <Suspense fallback={<PageHead>{head}</PageHead>}>
      {view === 'overview' && <Overview {...props} />}
      {view === 'tasks' && <Tasks {...props} />}
      {view === 'diagrams' && <Diagrams {...props} />}
      {view === 'contracts' && <Contracts {...props} />}
      {view === 'screens' && <Screens {...props} />}
      {view === 'manifest' && <Manifest {...props} />}
      {(view === 'memory' || view === 'notes') && <Notes key={view} {...props} of={view} />}
    </Suspense>
  )
}

/** All views side by side; in a narrow window a menu that says which one is on screen. */
function ViewSwitch({ view }: { view: PlanView }) {
  const show = (next: PlanView): void => goTo({ place: 'plan', view: next })
  const now = VIEWS.find(({ id }) => id === view)!
  return (
    <>
      <Segments className={styles.views} label={t('place.plan')} value={view} onChange={show} items={VIEWS.map(({ id }) => ({ value: id, label: t(`plan.view.${id}`) }))} />
      <Menu trigger={<button type="button" className={styles.view}><Icon name={now.icon} /><b>{t(`plan.view.${view}`)}</b><Icon name="chevron-down" size={12} /></button>}>
        {VIEWS.map(({ id, icon }) => <MenuItem key={id} icon={icon} checked={id === view} onClick={() => show(id)}>{t(`plan.view.${id}`)}</MenuItem>)}
      </Menu>
    </>
  )
}
