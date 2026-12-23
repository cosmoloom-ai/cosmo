import type { Ref } from 'react'
import { Diagram } from '../../../../core/diagrams/model'
import { IconButton } from '../../../kit/button'
import type { IconName } from '../../../kit/icon'
import { t } from '../../../lib/i18n'
import * as actions from '../editor/actions'
import type { Tool } from '../editor/editor'
import { frameType } from '../model/edits'
import type { Tools } from './canvas'
import styles from './canvas.module.css'
import { Palette } from './palette'

const TOOLS: readonly { tool: Tool; icon: IconName; key: string }[] = [
  { tool: 'select', icon: 'mouse-pointer-2', key: 'V' }, { tool: 'hand', icon: 'hand', key: 'H' }, { tool: 'connect', icon: 'spline', key: 'C' }, { tool: 'note', icon: 'message-square-plus', key: 'M' }
]

/** What the pointer does, and what can be put on the canvas. */
export function Toolbar({ tools, doc, tool, add }: { tools: Tools; doc: Diagram; tool: Tool; add: Ref<HTMLButtonElement> }) {
  const { board } = tools
  const isSequence = doc.kind === 'uml-sequence'
  const frame = frameType(doc)
  return (
    <div role="toolbar" aria-orientation="vertical" aria-label={t('diagrams.tools')} className={styles.tools}>
      <Palette tools={tools} doc={doc} trigger={<IconButton ref={add} icon="plus" size={32} iconSize={17} tip={t('diagrams.add_tip')} data-testid="diagram-add" />} />
      {isSequence && <IconButton icon="arrow-right-left" size={32} tip={t('diagrams.add_message')} data-testid="diagram-add-message" disabled={!doc.nodes.length} onClick={() => actions.addMessage(board)} />}
      {frame && <IconButton icon="frame" size={32} tip={t('diagrams.add_frame')} data-testid="diagram-add-frame" onClick={() => actions.add(board, frame)} />}
      <hr />
      {TOOLS.map(({ tool: one, icon, key }) => (
        <IconButton key={one} icon={icon} size={32} tip={t('diagrams.with_key', { name: t(`diagrams.tool_${one}`), key })} pressed={tool === one} data-testid={`diagram-tool-${one}`} onClick={() => board.editor.setTool(tool === one && one !== 'select' ? 'select' : one)} />
      ))}
    </div>
  )
}
