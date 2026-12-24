import { isContainer } from '../../../../core/diagrams/graph'
import { Kind } from '../../../../core/diagrams/kinds'
import { native } from '../../../../core/diagrams/mermaid'
import { Diagram, type Pos } from '../../../../core/diagrams/model'
import { MenuItem, MenuLine, SubMenu } from '../../../kit/menu'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { currentTheme } from '../../../lib/theme'
import * as actions from '../editor/actions'
import type { EditorState } from '../editor/editor'
import { copyMermaid, exportDiagram } from '../export'
import { buildIt } from '../inspector/code_part'
import { typeIcon } from '../looks'
import { frameType, typeName } from '../model/edits'
import { lookOf } from '../paint/look'
import type { Tools } from './canvas'

const key = (letter: string, shift = false): string => (MAC ? `${shift ? '⇧' : ''}⌘${letter}` : `Ctrl ${shift ? 'Shift ' : ''}${letter}`)

interface CanvasMenuProps {
  tools: Tools
  state: EditorState
  /** Where it was opened, for what is pasted or added. */
  at: Pos
  onNote: (on: string | null) => void
}

/** What can be done with what lies under the pointer. */
export function CanvasMenu({ tools: { board, gestures }, state: { doc, nodes, edges }, at, onNote }: CanvasMenuProps) {
  if (!doc) return null
  const { editor } = board
  const only = nodes.length + edges.length === 1 ? (nodes[0] ?? edges[0]!) : null
  const node = only ? Diagram.node(doc, only) : null
  if (!nodes.length && !edges.length) {
    return (
      <>
        <SubMenu icon="plus" label={t('diagrams.add')}>
          {Kind.rules(Diagram.kind(doc)).nodes.map((type) => <MenuItem key={type} icon={typeIcon(type)} onClick={() => actions.add(board, type, { at })}>{typeName(type)}</MenuItem>)}
        </SubMenu>
        <MenuItem icon="clipboard-paste" trail={key('V')} onClick={() => void actions.pasteCopied(board, at)}>{t('diagrams.paste')}</MenuItem>
        <MenuItem icon="message-square-plus" onClick={() => onNote(null)}>{t('diagrams.add_note')}</MenuItem>
        <MenuLine />
        <MenuItem icon="square-dashed" trail={key('A')} onClick={() => actions.selectAll(board)}>{t('diagrams.select_all')}</MenuItem>
        <MenuItem icon="scan" trail={MAC ? '⇧1' : 'Shift 1'} onClick={() => board.fit()}>{t('diagrams.fit')}</MenuItem>
        {doc.kind !== 'uml-sequence' && <MenuItem icon="wand-sparkles" disabled={doc.nodes.length < 2} onClick={() => actions.arranged(board)}>{t('diagrams.auto_layout')}</MenuItem>}
      </>
    )
  }
  return (
    <>
      {only && <MenuItem icon="text-cursor" trail={MAC ? '↩' : 'Enter'} onClick={() => editor.edit(only)}>{t('diagrams.edit_label')}</MenuItem>}
      {node && !isContainer(node) && <MenuItem icon="spline" trail="C" onClick={() => gestures.startLink({ id: node.id })}>{t('diagrams.connect_from_here')}</MenuItem>}
      {only && <MenuItem icon="message-square-plus" onClick={() => onNote(only)}>{t('diagrams.add_note')}</MenuItem>}
      {nodes.length > 0 && <MenuItem icon="sparkles" onClick={() => buildIt(editor.ref, doc.nodes.filter(({ id }) => nodes.includes(id)))}>{t('diagrams.build')}</MenuItem>}
      {nodes.length > 0 && (
        <>
          <MenuLine />
          <MenuItem icon="copy" trail={key('C')} onClick={() => void actions.copySelected(board)}>{t('diagrams.copy')}</MenuItem>
          <MenuItem icon="square-dashed" trail={key('X')} onClick={() => void actions.copySelected(board, true)}>{t('diagrams.cut')}</MenuItem>
          <MenuItem icon="plus" trail={key('D')} onClick={() => actions.duplicateSelected(board)}>{t('diagrams.duplicate')}</MenuItem>
        </>
      )}
      {nodes.length > 0 && frameType(doc) && doc.kind !== 'uml-sequence' && <MenuItem icon="group" trail={key('G')} onClick={() => actions.group(board)}>{t('diagrams.group')}</MenuItem>}
      {node && isContainer(node) && <MenuItem icon="ungroup" trail={key('G', true)} onClick={() => actions.ungroup(board)}>{t('diagrams.ungroup')}</MenuItem>}
      <MenuLine />
      <MenuItem icon="trash" danger trail={MAC ? '⌫' : 'Del'} onClick={() => actions.removeSelected(board)}>{t('common.delete')}</MenuItem>
    </>
  )
}

/** The ways out of Cosmo: pictures and Mermaid, of all of it or of what is selected. */
export function ExportMenu({ tools: { board }, doc, hasSelection }: { tools: Tools; doc: Diagram; hasSelection: boolean }) {
  const items = (onlySelection: boolean) => (
    <>
      <MenuItem icon="image" onClick={() => void exportDiagram(board, lookOf(currentTheme()), 'png', onlySelection)}>{t('diagrams.export_png')}</MenuItem>
      <MenuItem icon="image" onClick={() => void exportDiagram(board, lookOf(currentTheme()), 'svg', onlySelection)}>{t('diagrams.export_svg')}</MenuItem>
      <MenuItem icon="file-code" onClick={() => void exportDiagram(board, lookOf(currentTheme()), 'mermaid', onlySelection)}>{t(native(Diagram.kind(doc)) ? 'diagrams.mermaid_file' : 'diagrams.mermaid_flowchart')}</MenuItem>
      <MenuItem icon="copy" onClick={() => void copyMermaid(board, onlySelection)}>{t('diagrams.mermaid_copy')}</MenuItem>
    </>
  )
  return (
    <>
      {items(false)}
      {hasSelection && <><MenuLine /><SubMenu icon="square-dashed" label={t('diagrams.export_selection')}>{items(true)}</SubMenu></>}
    </>
  )
}
