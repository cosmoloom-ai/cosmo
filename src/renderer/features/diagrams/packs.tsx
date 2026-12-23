import { useState } from 'react'
import { PROVIDERS } from '../../../core/diagrams/icons/types'
import { Dialog } from '../../kit/dialog'
import { MenuItem, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './canvas/dialogs.module.css'

/** Names of companies are the same in every language. */
const NAMES: Record<(typeof PROVIDERS)[number], string> = { aws: 'AWS', azure: 'Azure', gcp: 'Google Cloud', oci: 'Oracle Cloud', huawei: 'Huawei Cloud', alibaba: 'Alibaba Cloud' }

/** Importing a vendor's icons: the menu items, and the question of whose they are when the files do not say. */
export function useIconPacks() {
  const [unknown, setUnknown] = useState<string | null>(null)
  const done = (result: { icons: number } | { unknown: string } | null | undefined): void => {
    if (!result) return
    if ('unknown' in result) return setUnknown(result.unknown)
    toast({ title: t('diagrams.icons_imported', { n: result.icons }), tone: 'ok' })
  }
  const choose = async (kind: 'file' | 'folder'): Promise<void> => done(await attempt(() => api.diagrams.choosePack(kind), t('diagrams.icons_failed')))
  const menu = (
    <SubMenu icon="shapes" label={t('diagrams.import_vendor_icons')}>
      <MenuItem icon="file-box" onClick={() => void choose('file')}>{t('diagrams.from_zip')}</MenuItem>
      <MenuItem icon="folder-open" onClick={() => void choose('folder')}>{t('diagrams.from_folder')}</MenuItem>
    </SubMenu>
  )
  const question = unknown && (
    <Dialog title={t('diagrams.whose_icons')} width={440} onClose={() => setUnknown(null)}>
      <div className={styles.vendors}>
        {PROVIDERS.map((provider) => <button key={provider} type="button" onClick={async () => {
          setUnknown(null)
          done(await attempt(() => api.diagrams.importPack(unknown, provider), t('diagrams.icons_failed')))
        }}>{NAMES[provider]}</button>)}
      </div>
    </Dialog>
  )
  return { menu, question }
}
