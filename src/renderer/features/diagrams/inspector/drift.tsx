import type { Difference } from '../../../../core/diagrams/drift'
import { Diagram } from '../../../../core/diagrams/model'
import { IconButton } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { t } from '../../../lib/i18n'
import { goTo } from '../../../lib/nav'
import type { Board } from '../editor/board'
import { connect } from '../model/edits'
import styles from './inspector.module.css'

const ICONS = { gone: 'file-x', not_drawn: 'spline', no_box: 'folder' } as const

/** A difference in the user's language; `nameOf`: how a box is called in it. */
export function driftText(one: Difference, nameOf: (id: string) => string): string {
  if (one.kind === 'gone') return t('diagrams.drift_gone', { box: nameOf(one.box), path: one.path })
  if (one.kind === 'no_box') return t('diagrams.drift_no_box', { path: one.path })
  return t('diagrams.drift_not_drawn', { from: nameOf(one.from), to: nameOf(one.to) })
}

/** Those that have to do with some of the boxes; with none given, all. */
export const driftAt = (all: readonly Difference[], ids: readonly string[]): readonly Difference[] =>
  ids.length === 0 ? all : all.filter((one) => (one.kind === 'gone' ? ids.includes(one.box) : one.kind === 'not_drawn' && (ids.includes(one.from) || ids.includes(one.to))))

/** Where the diagram says something else than the code, as Cosmo found it by itself. A missing line is drawn with one click. */
export function Drift({ board, doc, found }: { board: Board; doc: Diagram; found: readonly Difference[] }) {
  const nameOf = (id: string): string => Diagram.node(doc, id)?.label || id
  const show = (one: Difference): void => {
    if (one.kind === 'no_box') return goTo({ place: 'code', file: one.file })
    const boxes = one.kind === 'gone' ? [one.box] : [one.from, one.to]
    board.editor.select(boxes, [])
    board.reveal(boxes, [])
  }
  return (
    <section className={styles.rows} data-testid="diagram-drift">
      <h3>{t('diagrams.drift_title')}</h3>
      {found.map((one) => {
        const text = driftText(one, nameOf)
        return (
          <div key={text} className={styles.difference}>
            <button type="button" className={styles.row} data-tone="wait" data-tip={one.kind === 'not_drawn' ? t('diagrams.drift_via', { from: one.via[0], to: one.via[1] }) : undefined} onClick={() => show(one)}>
              <Icon name={ICONS[one.kind]} size={14} /><span className="grow">{text}</span>
            </button>
            {one.kind === 'not_drawn' && <IconButton icon="plus" size={26} tip={t('diagrams.drift_draw')} onClick={() => board.editor.change((d) => void connect(d, one.from, one.to))} />}
          </div>
        )
      })}
    </section>
  )
}
