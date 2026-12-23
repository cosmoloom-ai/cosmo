import { IconButton } from '../../../kit/button'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { useRoot } from '../../../lib/nav'
import { ServicesPage } from '../../integrations/services_page'
import { SettingsPage } from '../page'

/** The services Cosmo reads issues and pull requests from. */
export default function Integrations() {
  const root = useRoot()
  return (
    <SettingsPage intro={t('int.intro')} controls={<IconButton icon="refresh-cw" tip={t('int.refresh')} onClick={() => attempt(() => api.integrations.lookAgain())} />}>
      <ServicesPage root={root} />
    </SettingsPage>
  )
}
