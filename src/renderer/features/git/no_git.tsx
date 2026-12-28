import { Button } from '../../kit/button'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

/** What a page of the repository shows where the program git does not start: Windows comes without it. */
export const NoGit = () => (
  <Empty icon="git-branch" title={t('git.not_started')} hint={t('git.not_started_hint')}>
    <Button onClick={() => void attempt(() => api.app.openLink('https://git-scm.com/downloads'))}>{t('forge.how_to_install')}</Button>
  </Empty>
)
