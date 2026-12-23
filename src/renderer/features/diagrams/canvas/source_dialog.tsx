import { useState } from 'react'
import { Diagram } from '../../../../core/diagrams/model'
import { Button } from '../../../kit/button'
import { Dialog } from '../../../kit/dialog'
import { TextArea } from '../../../kit/field'
import { t } from '../../../lib/i18n'
import { engine } from '../engine/client'
import type { Editor } from '../editor/editor'
import styles from './dialogs.module.css'

/** The diagram as the text of its file. */
export function SourceDialog({ editor, doc, onClose }: { editor: Editor; doc: Diagram; onClose: () => void }) {
  const [first] = useState(() => Diagram.toText(doc))
  const [text, setText] = useState(first)
  const [error, setError] = useState<string | null>(null)
  const apply = async (): Promise<void> => {
    try {
      const next = await engine.ask('place', Diagram.from(JSON.parse(text)))
      editor.change((d) => {
        for (const name of Object.keys(d)) if (!(name in next)) delete (d as unknown as Record<string, unknown>)[name]
        Object.assign(d, next)
      })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <Dialog title={t('diagrams.source')} icon="braces" width={760} keep={text !== first} onClose={onClose} footer={
      <>
        {error && <span role="alert" className={styles.error} data-tip={error} data-tip-when="cut">{error}</span>}
        <Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button kind="primary" disabled={text === first} data-testid="diagram-source-apply" onClick={() => void apply()}>{t('diagrams.apply')}</Button>
      </>
    }>
      <TextArea autoFocus className={styles.source} rows={22} maxRows={22} value={text} aria-label={t('diagrams.source')} data-testid="diagram-source" onChange={(next) => { setText(next); setError(null) }} />
    </Dialog>
  )
}
