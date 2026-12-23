import { useState } from 'react'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'

/** The program that formats this project's files when they are saved. */
export function FormatterDialog({ root, onClose }: { root: string; onClose: () => void }) {
  const formatter = useLive(live.editorSettings.formatter, root)
  const [command, setCommand] = useState<string | null>(null)
  const [include, setInclude] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!formatter) return null
  const save = async (): Promise<void> => {
    const wanted = command ?? formatter.command
    try {
      await api.editorSettings.setFormatter(root, { command: wanted, include: (include ?? formatter.include.join(', ')).split(/,(?![^{]*\})/).map((glob) => glob.trim()).filter(Boolean) })
      // Whoever sets one up wants it used.
      if (wanted.trim()) await api.editorSettings.set({ format_on_save: true })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <Dialog title={t('code.formatter_title')} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" onClick={() => void save()}>{t('code.formatter_save')}</Button></>}>
      <div className="col gap16">
        <Labelled label={t('code.formatter_command')} hint={t('code.formatter_hint')} error={error}>
          <Field autoFocus className="mono" value={command ?? formatter.command} onChange={setCommand} placeholder={t('code.formatter_placeholder')} invalid={error !== null} onEnter={() => void save()} />
        </Labelled>
        <Labelled label={t('code.formatter_include')}><Field className="mono" value={include ?? formatter.include.join(', ')} onChange={setInclude} onEnter={() => void save()} /></Labelled>
      </div>
    </Dialog>
  )
}
