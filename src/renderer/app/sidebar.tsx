import { useRef } from 'react'
import type { WorkspaceInfo } from '../../shared/app'
import { SIDEBAR_WIDTH } from '../../shared/prefs'
import { Bell } from '../features/notices/bell'
import { Pet } from '../features/pet/pet'
import { PortTrouble } from '../features/ports/trouble'
import { FloatingButton } from '../features/terminals/floating'
import { TerminalsMark } from '../features/terminals/terminal_layer'
import { UsageLine } from '../features/usage/usage_line'
import { WorkList } from '../features/work/work_list'
import { Switcher } from '../features/workspaces/switcher'
import { IconButton } from '../kit/button'
import { Icon, type IconName } from '../kit/icon'
import { useMarked } from '../kit/mark'
import { Grip } from '../kit/split'
import { Kbd } from '../kit/text'
import { runCommand, useKeys } from '../lib/commands'
import { t } from '../lib/i18n'
import { goToPlace, type MainPlace, usePage } from '../lib/nav'
import { setPrefs, usePrefs } from '../lib/prefs'
import styles from './frame.module.css'
import { AwakeSign, UpdateSign } from './signs'

const PLACES: readonly [place: MainPlace, icon: IconName][] = [['home', 'house'], ['plan', 'list-checks'], ['code', 'file-code'], ['git', 'git-branch'], ['terminals', 'terminal']]

/** `text · keys`, for hover labels. */
export const withKeys = (text: string, keys: string | null): string => (keys ? `${text} · ${keys}` : text)

/** The column at the left, which its edge resizes and hiding narrows to nothing. */
export function Sidebar({ workspace }: { workspace: WorkspaceInfo }) {
  const { hidden, width } = usePrefs((prefs) => prefs.sidebar)
  const column = useRef<HTMLDivElement>(null)
  const now = useRef(width)
  const drag = (delta: number): void => {
    now.current = Math.min(SIDEBAR_WIDTH.most, Math.max(SIDEBAR_WIDTH.least, width + delta))
    column.current!.style.setProperty('--side-width', `${now.current}px`)
  }
  const save = (next = now.current): void => void setPrefs({ sidebar: { width: next } })
  return (
    <>
      <div ref={column} className={styles.side} data-hidden={hidden || undefined} style={{ ['--side-width' as string]: `${width}px` }}><Content workspace={workspace} /></div>
      {!hidden && <div className={styles.edge}><Grip orientation="vertical" label={t('sidebar.resize')} onDrag={drag} onEnd={save} onDoubleClick={() => save(SIDEBAR_WIDTH.normal)} /></div>}
    </>
  )
}

function Content({ workspace }: { workspace: WorkspaceInfo }) {
  const page = usePage()
  const { place } = page
  const shown = page.place === 'task' ? page.run : page.place === 'mission' ? page.id : page.place
  const marked = useMarked<HTMLElement>(`${workspace.root} ${shown}`, () => document.querySelector<HTMLElement>(`.${styles.sheet}`))
  const newKeys = useKeys('task.new')
  const pet = usePrefs((prefs) => prefs.pet)
  const status = usePrefs((prefs) => prefs.status_bar)
  return (
    <aside ref={marked}>
      <div className={styles.sideTop}>
        <IconButton icon="search" tip={withKeys(t('palette.title'), useKeys('app.palette'))} onClick={() => runCommand('app.palette')} />
        <IconButton icon="panel-left" tip={t('sidebar.hide')} onClick={() => setPrefs({ sidebar: { hidden: true } })} />
      </div>
      <Switcher current={workspace} />
      <button type="button" className={styles.newTask} data-testid="new-task" onClick={() => runCommand('task.new')}><Icon name="plus" size={16} />{t('work.new')}{newKeys && <Kbd>{newKeys}</Kbd>}</button>
      <nav className={styles.places} aria-label={t('place.all')}>
        {PLACES.map(([name, icon]) => (
          <button key={name} type="button" className={styles.place} data-testid={`place-${name}`} aria-current={place === name ? 'page' : undefined} onClick={() => goToPlace(name)}><Icon name={icon} size={16} />{t(`place.${name}`)}{name === 'terminals' && <TerminalsMark root={workspace.root} />}</button>
        ))}
      </nav>
      <div className={styles.work}><WorkList /></div>
      {pet && <Pet />}
      {status && <UpdateSign />}
      <footer className={styles.sideFoot}>
        <IconButton icon="settings" tip={withKeys(t('place.settings'), useKeys('app.settings'))} onClick={() => runCommand('app.settings')} />
        <Bell />
        <FloatingButton />
        <PortTrouble />
        {status && <AwakeSign />}
        <span className="grow" />
        {status && <UsageLine />}
      </footer>
    </aside>
  )
}
