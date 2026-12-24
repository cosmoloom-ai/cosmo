import { PageHead } from '../../app/page_head'
import type { PageProps } from '../../app/pages'
import { t } from '../../lib/i18n'
import { Browser } from './browser'
import styles from './browser.module.css'

/** The browser of the project's own folder, without a task: the one its tasks in that folder use, too. */
export default function BrowserPage({ workspace: { root } }: PageProps<'browser'>) {
  return (
    <div className={styles.page} data-context-alone="browser">
      <PageHead title={t('place.browser')} />
      <Browser root={root} cwd={root} run={null} />
    </div>
  )
}
