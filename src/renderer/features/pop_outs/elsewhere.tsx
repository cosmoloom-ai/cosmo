import type { Page } from '../../../shared/page'
import { PageHead } from '../../app/page_head'
import { Button } from '../../kit/button'
import { MenuItem } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { ALONE } from '../../lib/alone'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { popOut, usePopOut } from './pop_outs'
import styles from './pop_outs.module.css'

/** Where a page would be that is in a window of its own. */
export function Elsewhere({ root, page, head = true }: { root: string; page: Page; head?: boolean }) {
  return (
    <>
      {head && <PageHead title={t(page.place === 'design' ? 'design.view.diagrams' : `place.${page.place}`)} />}
      <div className={styles.elsewhere}>
        <Empty icon="app-window" title={t(page.place === 'terminals' && page.shell ? 'pop.elsewhere_terminal' : `pop.elsewhere_${page.place}`)}>
          <div className="row gap8">
            <Button onClick={() => void popOut(root, page)}>{t('pop.show')}</Button>
            <Button kind="ghost" onClick={() => void api.popOuts.close(root, page)}>{t('pop.back')}</Button>
          </div>
        </Empty>
      </div>
    </>
  )
}

/** For the menu of a task, a file, a terminal or a diagram. Nothing in a window that has it alone. */
export function PopOutItem({ root, page }: { root: string; page: Page }) {
  const isOut = usePopOut(root, page) !== undefined
  if (ALONE) return null
  return <MenuItem icon="app-window" onClick={() => void popOut(root, page)}>{t(isOut ? 'pop.show' : 'pop.out')}</MenuItem>
}
