import { type ReactNode, useRef } from 'react'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram } from '../../../../core/diagrams/model'
import type { DiagramNote } from '../../../../shared/diagrams'
import { IconButton } from '../../../kit/button'
import { Icon, type IconName } from '../../../kit/icon'
import { useLeave } from '../../../kit/leave'
import { Grip } from '../../../kit/split'
import { t } from '../../../lib/i18n'
import { setPrefs, usePrefs } from '../../../lib/prefs'
import * as actions from '../editor/actions'
import type { Board } from '../editor/board'
import { frameType } from '../model/edits'
import { diagramFields } from '../model/fields'
import { type Problem, problemsOf } from '../model/problems'
import { EdgeDetails } from './edge_details'
import { CodePart } from './code_part'
import styles from './inspector.module.css'
import { NodeDetails } from './node_details'
import { TextRow } from './parts'

const LEAST_WIDTH = 240
const MOST_WIDTH = 460

interface InspectorProps {
  board: Board
  doc: Diagram
  nodes: readonly string[]
  edges: readonly string[]
  side: 'left' | 'right'
  notes: readonly DiagramNote[]
  onNote: (note: DiagramNote) => void
  onClose: () => void
}

/** What is selected, and everything that can be written about it; without a selection the diagram itself. */
export function Inspector({ board, doc, nodes, edges, side, notes, onNote, onClose }: InspectorProps) {
  const panel = useRef<HTMLElement>(null)
  const width = usePrefs((prefs) => prefs.diagram_details_width)
  const start = useRef(width)
  const now = useRef(width)
  const node = nodes.length === 1 && !edges.length ? Diagram.node(doc, nodes[0]!) : null
  const edge = edges.length === 1 && !nodes.length ? Diagram.edge(doc, edges[0]!) : null
  const count = nodes.length + edges.length
  const title = node ? node.label || node.id : edge ? edge.label || t('diagrams.connection') : count ? t('diagrams.selected_n', { n: count }) : t('diagrams.about')
  return (
    <aside
      ref={useLeave(panel)} className={styles.panel} data-side={side} style={{ ['--width' as string]: `${width}px` }} aria-label={t('diagrams.inspector')} data-testid="diagram-inspector"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.stopPropagation()
        board.stage.element.focus({ preventScroll: true })
      }}
    >
      <Grip
        orientation="vertical" label={t('diagrams.details_width')} onStart={() => void (start.current = width)}
        onDrag={(delta) => {
          now.current = Math.min(MOST_WIDTH, Math.max(LEAST_WIDTH, start.current + (side === 'left' ? delta : -delta)))
          panel.current?.style.setProperty('--width', `${now.current}px`)
        }}
        onEnd={() => void setPrefs({ diagram_details_width: Math.round(now.current) })} onDoubleClick={() => void setPrefs({ diagram_details_width: 288 })}
      />
      <header className={styles.head}>
        <span className="cut" data-tip={title} data-tip-when="cut">{title}</span>
        <IconButton icon="x" size={26} tip={t('common.close')} onClick={onClose} />
      </header>
      <div className={styles.body}>
        {node ? <NodeDetails board={board} doc={doc} node={node} /> : edge ? <EdgeDetails board={board} doc={doc} edge={edge} /> : count ? <Many board={board} doc={doc} nodes={nodes} /> : <About board={board} doc={doc} notes={notes} onNote={onNote} />}
        {(nodes.length > 0 || count === 0) && <CodePart board={board} doc={doc} ids={nodes} />}
      </div>
    </aside>
  )
}

const ALIGN: readonly { how: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'; icon: IconName }[] = [
  { how: 'left', icon: 'align-start-vertical' }, { how: 'center', icon: 'align-center-vertical' }, { how: 'right', icon: 'align-end-vertical' },
  { how: 'top', icon: 'align-start-horizontal' }, { how: 'middle', icon: 'align-center-horizontal' }, { how: 'bottom', icon: 'align-end-horizontal' }
]

/** For several at once. What is drawn from its data has no places to line up. */
function Many({ board, doc, nodes }: { board: Board; doc: Diagram; nodes: readonly string[] }) {
  const isFree = !Kind.isWhole(Diagram.kind(doc))
  return (
    <div className={styles.fields}>
      {isFree && nodes.length > 1 && (
        <div className={styles.aligns}>
          {ALIGN.slice(0, 3).map(({ how, icon }) => <IconButton key={how} icon={icon} size={32} tip={t(`diagrams.align_${how}`)} data-testid={`diagram-align-${how}`} onClick={() => actions.align(board, how)} />)}
          <IconButton icon="align-horizontal-distribute-center" size={32} tip={t('diagrams.distribute_x')} disabled={nodes.length < 3} onClick={() => actions.distribute(board, 'x')} />
          {ALIGN.slice(3).map(({ how, icon }) => <IconButton key={how} icon={icon} size={32} tip={t(`diagrams.align_${how}`)} data-testid={`diagram-align-${how}`} onClick={() => actions.align(board, how)} />)}
          <IconButton icon="align-vertical-distribute-center" size={32} tip={t('diagrams.distribute_y')} disabled={nodes.length < 3} onClick={() => actions.distribute(board, 'y')} />
        </div>
      )}
      <div className={styles.rows}>
        {nodes.length > 0 && <Row icon="copy" onClick={() => actions.duplicateSelected(board)}>{t('diagrams.duplicate')}</Row>}
        {nodes.length > 0 && frameType(doc) && <Row icon="group" onClick={() => actions.group(board)}>{t('diagrams.group')}</Row>}
        <Row icon="trash" onClick={() => actions.removeSelected(board)}>{t('common.delete')}</Row>
      </div>
    </div>
  )
}

const Row = ({ icon, onClick, children }: { icon: IconName; onClick: () => void; children: ReactNode }) => <button type="button" className={styles.row} onClick={onClick}><Icon name={icon} size={14} /><span className="grow">{children}</span></button>

function About({ board, doc, notes, onNote }: { board: Board; doc: Diagram; notes: readonly DiagramNote[]; onNote: (note: DiagramNote) => void }) {
  const problems = problemsOf(doc)
  const show = ({ id }: Problem): void => {
    if (!id) return
    const isEdge = Diagram.edge(doc, id) !== null
    board.editor.select(isEdge ? [] : [id], isEdge ? [id] : [])
    board.reveal(isEdge ? [] : [id], isEdge ? [id] : [])
  }
  return (
    <div className={styles.fields}>
      {diagramFields(doc).map((field) => <TextRow key={field.key} name={field.key} form={field.form} value={field.read(doc)} onChange={(value) => board.editor.change((d) => field.write(d, value), `diagram ${field.key}`)} />)}
      {problems.length > 0 && (
        <section className={styles.rows} data-testid="diagram-problems">
          <h3>{t('diagrams.problems_title')}</h3>
          {problems.map((problem, i) => <button key={i} type="button" className={styles.row} data-tone="wait" onClick={() => show(problem)}><Icon name="circle-alert" size={14} /><span className="grow">{problem.text}</span></button>)}
        </section>
      )}
      {notes.length > 0 && (
        <section className={styles.rows} data-testid="diagram-notes">
          <h3>{t('diagrams.notes')}</h3>
          {notes.map((note, i) => <button key={note.id} type="button" className={styles.row} onClick={() => onNote(note)}><span className={styles.number} data-sent={note.sent !== null || undefined}>{i + 1}</span><span className="grow">{note.text}</span></button>)}
        </section>
      )}
    </div>
  )
}
