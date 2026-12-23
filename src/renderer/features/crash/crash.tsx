import { useEffect, useState } from 'react'
import type { CrashReport } from '../../../shared/crash'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './crash.module.css'

/** Offers the report of the last crash, once: to copy it or to see its file. Nothing is sent anywhere. */
export function CrashOffer() {
  const [report, setReport] = useState<CrashReport | null>(null)
  useEffect(() => void api.crash.pending().then(setReport, () => {}), [])
  if (!report) return null
  const { what, reason, text } = report
  const close = (): void => {
    setReport(null)
    void attempt(() => api.crash.dismiss())
  }
  const copy = (): Promise<void> => attempt(async () => {
    await navigator.clipboard.writeText(text)
    toast({ title: t('crash.copied'), tone: 'ok' })
  }).then(() => {})
  return (
    <Dialog
      title={t(what === 'app' ? 'crash.title' : 'crash.title_window')} width={520} keep onClose={close}
      footer={<><Button className="start" kind="ghost" icon="folder-open" onClick={() => attempt(() => api.crash.showFile())}>{t('crash.show_file')}</Button><Button onClick={close}>{t('crash.dismiss')}</Button><Button kind="primary" icon="copy" autoFocus onClick={copy}>{t('crash.copy')}</Button></>}
    >
      <div className={styles.body} data-testid="crash">
        <p>{t(what === 'app' ? 'crash.body' : 'crash.body_window')}</p>
        <pre tabIndex={0}>{reason}</pre>
      </div>
    </Dialog>
  )
}
