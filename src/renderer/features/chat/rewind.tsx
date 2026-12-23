import { useEffect, useState } from 'react'
import type { SessionKey } from '../../../shared/session'
import { CheckBox } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { putBack } from './drafts'
import { draftFrom } from './said'

/** Asks before a chat goes back to an earlier message: what comes after it is gone, and the files can go back too. */
export function Rewind({ session, seq, onClose }: { session: SessionKey; seq: number; onClose: () => void }) {
  const [check, setCheck] = useState<{ files: boolean }>()
  const [files, setFiles] = useState(false)
  useEffect(() => {
    void attempt(() => api.chat.rewindCheck(session, seq)).then((found) => (found ? setCheck(found) : onClose()))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (!check) return null
  const rewind = async (): Promise<void> => {
    const text = await attempt(() => api.chat.rewind(session, seq, files))
    if (text) putBack(session, draftFrom(text))
  }
  return (
    <Confirm title={t('chat.rewind_title')} text={t('chat.rewind_detail')} action={t('chat.rewind')} danger={files} onConfirm={rewind} onClose={onClose}>
      {check.files ? <CheckBox on={files} onChange={setFiles}>{t('chat.rewind_files')}</CheckBox> : <p className="dim">{t('chat.rewind_no_files')}</p>}
    </Confirm>
  )
}
