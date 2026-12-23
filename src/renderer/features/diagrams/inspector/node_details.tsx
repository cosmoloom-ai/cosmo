import { useState } from 'react'
import { isContainer, membersOf, parentMap } from '../../../../core/diagrams/graph'
import { IP_TYPES, PART_KINDS } from '../../../../core/diagrams/hw'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type Node } from '../../../../core/diagrams/model'
import { seedData } from '../../../../core/diagrams/size'
import { Segments } from '../../../kit/choice'
import { IconButton } from '../../../kit/button'
import { Fold } from '../../../kit/fold'
import { Icon } from '../../../kit/icon'
import { t, textOr } from '../../../lib/i18n'
import type { Board } from '../editor/board'
import { growFrames, placeInRow, putInto, reorder, typeName } from '../model/edits'
import { type FieldOf, nodeFields } from '../model/fields'
import styles from './inspector.module.css'
import { ChoiceRow, LogoRow, TextRow } from './parts'

const LOGO_LESS = new Set(['class', 'interface', 'enum', 'entity', 'initial', 'final', 'fork', 'join', 'merge', 'decision', 'choice', 'note', 'text', 'usecase', 'state', 'start', 'end', 'action', 'actor', 'layer', 'block', 'part', 'ip', 'screen', 'person'])
const PLATFORMS = ['web', 'mobile', 'desktop'] as const

/** The names of parts and blocks; the ones without a word of their own as they are written. */
const partName = (kind: string): string => textOr(`dpart.${kind}`, kind)

export function NodeDetails({ board, doc, node }: { board: Board; doc: Diagram; node: Node }) {
  const [showsMore, setShowsMore] = useState(false)
  const { editor } = board
  const change = (edit: (node: Node, d: Diagram) => void, key: string | null = null): void => {
    editor.change((d) => {
      const it = Diagram.node(d, node.id)
      if (it) edit(it, d)
    }, key && `${node.id} ${key}`)
  }
  const isFrame = isContainer(node)
  const { nodes: types } = Kind.rules(Diagram.kind(doc))
  const fields = nodeFields(doc, node, isFrame)
  const extra = fields.filter(({ isExtra }) => isExtra)
  const filled = extra.filter(({ read }) => read(node))
  const inside = new Set(membersOf(doc, node.id))
  const frames = doc.nodes.filter((n) => isContainer(n) && n.id !== node.id && !inside.has(n.id))
  const row = (field: FieldOf<Node>) => <TextRow key={`${node.id} ${field.key}`} name={field.key} form={field.form} value={field.read(node)} onChange={(value) => change((n) => field.write(n, value), field.key)} />
  const setType = (type: string): void => change((n) => {
    n.type = type
    if (Object.keys(n.data).length === 0) seedData(n)
  })
  const [first, ...rest] = fields.filter(({ isExtra }) => !isExtra)
  return (
    <>
      <div className={styles.fields}>
        {first && row(first)}
        <ChoiceRow label={t('diagrams.type')} value={node.type} options={[...new Set([node.type, ...types])].map((type) => ({ value: type, label: typeName(type) }))} onChange={setType} />
        {node.type === 'part' && <ChoiceRow label={t('diagrams.f_part')} value={node.data.part ?? null} options={PART_KINDS.map((kind) => ({ value: kind, label: partName(kind) }))} onChange={(part) => change((n) => void (n.data.part = part))} />}
        {node.type === 'ip' && <ChoiceRow label={t('diagrams.f_ip_type')} value={node.data.ipType ?? null} options={IP_TYPES.map((kind) => ({ value: kind, label: partName(kind) }))} onChange={(type) => change((n) => void (n.data.ipType = type))} />}
        {(node.type === 'screen' || node.type === 'client') && (
          <div className={styles.field}>
            <span>{t('diagrams.f_platform')}</span>
            <Segments label={t('diagrams.f_platform')} value={(node.data.platform ?? '') as (typeof PLATFORMS)[number]} items={PLATFORMS.map((value) => ({ value, label: t(`diagrams.${value}`) }))} onChange={(platform) => change((n) => void (n.data.platform = platform))} />
          </div>
        )}
        {!isFrame && !LOGO_LESS.has(node.type) && <LogoRow value={node.data.tech ?? null} onChange={(title) => change((n) => void (n.data.tech = title ?? undefined))} />}
        {rest.map(row)}
        {filled.map(row)}
        {frames.length > 0 && (
          <ChoiceRow
            label={t('diagrams.frame')} value={parentMap(doc).get(node.id) ?? ''} options={[{ value: '', label: t('diagrams.no_frame') }, ...frames.map((n) => ({ value: n.id, label: n.label || n.id }))]}
            onChange={(frame) => change((_, d) => {
              putInto(d, node.id, frame || null)
              if (frame) growFrames(d, new Set([frame]))
            })}
          />
        )}
      </div>
      {doc.kind === 'uml-sequence' && node.type !== 'note' && (
        <div className={styles.ends}>
          <IconButton icon="arrow-left" tip={t('diagrams.move_left')} onClick={() => change((_, d) => reorder(d, node.id, placeInRow(d, node.id) - 1))} />
          <IconButton icon="arrow-right" tip={t('diagrams.move_right')} onClick={() => change((_, d) => reorder(d, node.id, placeInRow(d, node.id) + 1))} />
        </div>
      )}
      {extra.length > filled.length && (
        <>
          <button type="button" className={styles.more} aria-expanded={showsMore} data-testid="diagram-more-fields" onClick={() => setShowsMore(!showsMore)}><Icon name={showsMore ? 'chevron-down' : 'chevron-right'} size={13} />{t('diagrams.more')}</button>
          <Fold open={showsMore} className={styles.fields}>{extra.filter((field) => !filled.includes(field)).map(row)}</Fold>
        </>
      )}
    </>
  )
}
