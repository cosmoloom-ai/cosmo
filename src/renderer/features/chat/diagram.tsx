import { useState } from 'react'
import { IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { CodeBlock } from '../../kit/markdown'
import { t } from '../../lib/i18n'
import { Drawn, useMermaid } from '../code/viewers/mermaid_picture'
import styles from './diagram.module.css'

/** A diagram an agent wrote as Mermaid text, drawn; its text on a click, and where it cannot be drawn. */
export function ChatDiagram({ code }: { code: string }) {
  const drawing = useMermaid(code)
  const [asText, setAsText] = useState(false)
  const [large, setLarge] = useState(false)
  // An answer that is still being written may not be a diagram yet.
  if (!drawing) return <CodeBlock code={code} language="mermaid" />
  return (
    <figure className={styles.diagram}>
      <figcaption>{t('chat.diagram')}<span className="grow" /><IconButton icon="maximize-2" size={24} iconSize={13} tip={t('chat.enlarge')} onClick={() => setLarge(true)} /><IconButton icon={asText ? 'image' : 'code'} size={24} iconSize={13} tip={t(asText ? 'chat.show_diagram' : 'chat.show_code')} onClick={() => setAsText(!asText)} /></figcaption>
      {asText ? <CodeBlock code={code} language="mermaid" /> : <div className={styles.paper} style={{ ['--width' as string]: `${drawing.w}px` }}><Drawn drawing={drawing} /></div>}
      {large && <Dialog title={t('chat.diagram')} width={Math.max(480, Math.min(innerWidth - 80, drawing.w * 1.4 + 48))} onClose={() => setLarge(false)}><div className={styles.large}><Drawn drawing={drawing} /></div></Dialog>}
    </figure>
  )
}
