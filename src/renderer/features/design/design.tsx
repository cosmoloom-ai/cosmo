import type { ReactNode } from 'react'
import type { PageProps } from '../../app/pages'
import { laterView } from '../../app/page_head'
import { Segments } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { goTo, type DesignView } from '../../lib/nav'
import styles from './design.module.css'
import { VIEWS } from './views'

/** What every view gets. `head`: the switch between the views, first in its `PageHead`. */
export interface ViewProps {
  root: string
  item?: string
  head: ReactNode
}

const Diagrams = laterView(async () => ({ default: (await import('../diagrams/diagrams')).Diagrams }))
const Contracts = laterView(async () => ({ default: (await import('./contracts/contracts')).Contracts }))
const Screens = laterView(async () => ({ default: (await import('./screens/screens')).Screens }))

/** Diagrams & Screens: what agents drew and designed in chats, and the API contracts of the project. */
export function DesignPage({ workspace: { root }, page: { view, item } }: PageProps<'design'>) {
  const running = useLive(live.designUpdates.state, root)?.running
  const head = <><ViewSwitch view={view} />{running && <Busy>{t('updates.running')}</Busy>}</>
  const props: ViewProps = { root, item, head }
  return (
    <>
      {view === 'diagrams' && <Diagrams {...props} />}
      {view === 'contracts' && <Contracts {...props} />}
      {view === 'screens' && <Screens {...props} />}
    </>
  )
}

/** All views side by side; in a narrow window a menu that says which one is on screen. */
function ViewSwitch({ view }: { view: DesignView }) {
  const show = (next: DesignView): void => goTo({ place: 'design', view: next })
  const now = VIEWS.find(({ id }) => id === view)!
  return (
    <>
      <Segments className={styles.views} label={t('place.design')} value={view} onChange={show} items={VIEWS.map(({ id }) => ({ value: id, label: t(`design.view.${id}`) }))} />
      <Menu trigger={<button type="button" className={styles.view}><Icon name={now.icon} /><b>{t(`design.view.${view}`)}</b><Icon name="chevron-down" size={12} /></button>}>
        {VIEWS.map(({ id, icon }) => <MenuItem key={id} icon={icon} checked={id === view} onClick={() => show(id)}>{t(`design.view.${id}`)}</MenuItem>)}
      </Menu>
    </>
  )
}
