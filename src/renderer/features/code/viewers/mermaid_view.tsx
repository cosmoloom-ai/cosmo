import { type ReactNode, useMemo, useState } from 'react'
import { CodeBlock } from '../../../kit/markdown'
import { t } from '../../../lib/i18n'
import { type Doc, useDocText } from '../doc'
import styles from './mermaid.module.css'
import { Drawn, useMermaid } from './mermaid_picture'
import { useZoom, ZoomStage, ZoomTools } from './zoom_stage'

const WAIT_MS = 250

/** A Mermaid file as a drawing. */
export function MermaidView({ doc, bar, banner }: { doc: Doc; bar: (tools?: ReactNode) => ReactNode; banner: ReactNode }) {
  const text = useDocText(doc, WAIT_MS)
  const drawing = useMermaid(text)
  const zoom = useZoom()
  const [fits, setFits] = useState(1)
  const size = useMemo(() => (drawing ? { w: drawing.w, h: drawing.h } : null), [drawing])
  return (
    <>
      {bar(drawing && <ZoomTools zoom={zoom} fits={fits} />)}
      {banner}
      {drawing === null ? <div className={styles.unknown}><div className={styles.source}><p>{t('code.mermaid_unknown')}</p><CodeBlock code={text} language="mermaid" /></div></div>
        : <ZoomStage size={size} zoom={zoom} onFit={setFits}>{drawing && <Drawn drawing={drawing} />}</ZoomStage>}
    </>
  )
}
