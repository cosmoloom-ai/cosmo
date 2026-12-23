import type { ComponentType, ReactNode } from 'react'
import { PinButton } from '../features/pop_outs/pin_button'
import { IconButton } from '../kit/button'
import { ALONE } from '../lib/alone'
import { t } from '../lib/i18n'
import { later } from '../lib/later'
import { setPrefs, usePrefs } from '../lib/prefs'
import styles from './frame.module.css'

/** The top of a page: its title and what belongs to it, at the end at most three controls. The window is dragged by it. */
export function PageHead({ title, children, controls }: { title?: string; children?: ReactNode; controls?: ReactNode }) {
  // A window with one page alone has no sidebar.
  const hidden = usePrefs((prefs) => prefs.sidebar.hidden) && !ALONE
  return (
    <header className={styles.head} data-lead={hidden || undefined} data-alone={ALONE ? '' : undefined}>
      {hidden && <IconButton icon="panel-left" tip={t('sidebar.show')} onClick={() => setPrefs({ sidebar: { hidden: false } })} />}
      {title && <h1 className="cut" data-tip={title} data-tip-when="cut">{title}</h1>}
      {children}
      <span className="grow" />
      {controls}
      {ALONE && <PinButton />}
    </header>
  )
}

/** One of the views of a page, loaded when it is first shown or once the window has nothing else to do. Until then it has its head, which is there at once. */
export function laterView<P extends { head: ReactNode }>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const View = later(load, ({ head }: P) => <PageHead>{head}</PageHead>)
  if (!ALONE) requestIdleCallback(View.preload)
  return View
}
