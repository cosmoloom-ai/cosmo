import { type ReactNode, useEffect, useState } from 'react'
import { IconButton } from '../../../kit/button'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import type { Tools } from './canvas'
import styles from './canvas.module.css'

/** Undo, what is asked of an agent, and how large the drawing is shown. */
export function Bottom({ tools: { board }, canUndo, canRedo, children }: { tools: Tools; canUndo: boolean; canRedo: boolean; children: ReactNode }) {
  const { editor } = board
  return (
    <div className={styles.bottom}>
      <div className={`${styles.pill} ${styles.history}`}>
        <IconButton icon="undo-2" size={32} tip={t('diagrams.with_key', { name: t('diagrams.undo'), key: MAC ? '⌘Z' : 'Ctrl Z' })} disabled={!canUndo} data-testid="diagram-undo" onClick={() => editor.undo()} />
        <IconButton icon="redo-2" size={32} tip={t('diagrams.with_key', { name: t('diagrams.redo'), key: MAC ? '⇧⌘Z' : 'Ctrl Y' })} disabled={!canRedo} data-testid="diagram-redo" onClick={() => editor.redo()} />
      </div>
      {children}
      <Zoom board={board} />
    </div>
  )
}

function Zoom({ board }: { board: Tools['board'] }) {
  const [zoom, setZoom] = useState(board.stage.view.zoom)
  useEffect(() => board.onView(() => setZoom(board.stage.view.zoom)), [board])
  return (
    <div className={styles.pill}>
      <IconButton icon="minus" size={32} tip={t('diagrams.zoom_out')} data-testid="diagram-zoom-out" onClick={() => board.zoom(1 / 1.2)} />
      <button type="button" className={styles.zoom} data-tip={t('diagrams.zoom_tip')} data-testid="diagram-zoom" onClick={() => board.zoomTo(1)}>{t('diagrams.percent', { n: Math.round(zoom * 100) })}</button>
      <IconButton icon="plus" size={32} tip={t('diagrams.zoom_in')} data-testid="diagram-zoom-in" onClick={() => board.zoom(1.2)} />
      <IconButton icon="scan" size={32} tip={t('diagrams.fit_tip')} data-testid="diagram-fit" onClick={() => board.fit()} />
    </div>
  )
}
