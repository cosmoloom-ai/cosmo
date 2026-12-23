import type { ReactNode } from 'react'
import type { PageProps } from '../../app/pages'
import { laterView } from '../../app/page_head'
import { Segments } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { goTo, type PlanView } from '../../lib/nav'
import { Overview } from './overview/overview'
import styles from './plan.module.css'
import { VIEWS } from './views'

/** What every view of Plan gets. `head`: the switch between the views, first in its `PageHead`. */
export interface ViewProps {
  root: string
  item?: string
  head: ReactNode
}

const Tasks = laterView(async () => ({ default: (await import('./tasks/tasks')).Tasks }))
const Diagrams = laterView(async () => ({ default: (await import('../diagrams/diagrams')).Diagrams }))
const Contracts = laterView(async () => ({ default: (await import('./contracts/contracts')).Contracts }))
const Screens = laterView(async () => ({ default: (await import('./screens/screens')).Screens }))
const Manifest = laterView(async () => ({ default: (await import('./manifest/manifest')).Manifest }))
const Notes = laterView(async () => ({ default: (await import('./notes/notes')).Notes }))

/** Plan: the way from an idea to running agents, and what the agents know of the project. */
export function PlanPage({ workspace: { root }, page: { view, item } }: PageProps<'plan'>) {
  const head = <ViewSwitch view={view} />
  const props: ViewProps = { root, item, head }
  return (
    <>
      {view === 'overview' && <Overview {...props} />}
      {view === 'tasks' && <Tasks {...props} />}
      {view === 'diagrams' && <Diagrams {...props} />}
      {view === 'contracts' && <Contracts {...props} />}
      {view === 'screens' && <Screens {...props} />}
      {view === 'manifest' && <Manifest {...props} />}
      {(view === 'memory' || view === 'notes') && <Notes key={view} {...props} of={view} />}
    </>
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
