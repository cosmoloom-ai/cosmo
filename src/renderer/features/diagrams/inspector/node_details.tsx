import { useState } from 'react'
import { quartersOf } from '../../../../core/diagrams/contents'
import { isContainer, membersOf, parentMap } from '../../../../core/diagrams/graph'
import { IP_TYPES, PART_KINDS } from '../../../../core/diagrams/hw'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type Node } from '../../../../core/diagrams/model'
import { EVENTS, GATEWAYS, TASKS } from '../../../../core/diagrams/scene/shapes'
import { lookOf, symbolOf } from '../../../../core/diagrams/shapes'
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

/** Drawings of their own that have room for a logo. */
const LOGO_TYPES = new Set(['system', 'container', 'component', 'external-system', 'external-entity', 'database', 'datastore', 'queue', 'package', 'node', 'artifact', 'client', 'api-gateway', 'service', 'process', 'broker', 'participant', 'user', 'box', 'rounded', 'ellipse', 'diamond', 'server-unit', 'switch-unit', 'storage-unit', 'firewall-unit', 'image'])
const hasLogo = (type: string): boolean => LOGO_TYPES.has(type) || !['sheet', undefined].includes(lookOf(type)?.form)
/** What a box can be beyond its type. */
const MARKERS: Readonly<Record<string, readonly string[]>> = {
  'start-event': ['none', ...EVENTS], 'intermediate-event': ['none', ...EVENTS], 'end-event': ['none', ...EVENTS], task: ['none', ...TASKS], gateway: GATEWAYS, button: ['primary', 'secondary']
}
const TURNS = ['0', '90', '180', '270'] as const
const markName = (mark: string): string => textOr(`dmark.${mark}`, mark)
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
  const marks = MARKERS[node.type]
  const isSequence = doc.kind === 'uml-sequence'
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
        {!isFrame && hasLogo(node.type) && <LogoRow value={node.data.tech ?? null} onChange={(title) => change((n) => void (n.data.tech = title ?? undefined))} />}
        {marks && <ChoiceRow label={t('diagrams.f_marker')} value={node.data.marker || marks[0]!} options={marks.map((mark) => ({ value: mark, label: markName(mark) }))} onChange={(mark) => change((n) => void (n.data.marker = mark === marks[0] ? undefined : mark))} />}
        {(node.type === 'checkbox' || node.type === 'toggle') && <ChoiceRow label={t('diagrams.f_state')} value={node.data.value ? 'on' : 'off'} options={['off', 'on'].map((mark) => ({ value: mark, label: markName(mark) }))} onChange={(state) => change((n) => void (n.data.value = state === 'on' ? 'on' : undefined))} />}
        {rest.map(row)}
        {symbolOf(node.type) && !symbolOf(node.type)!.layers && !marks && <ChoiceRow label={t('diagrams.f_rotation')} value={TURNS[quartersOf(node)]!} options={TURNS.map((turn) => ({ value: turn, label: `${turn}°` }))} onChange={(turn) => change((n) => void (n.data.rotation = Number(turn) || undefined))} />}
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
      {Kind.isWhole(Diagram.kind(doc)) && node.type !== 'note' && (
        <div className={styles.ends}>
          <IconButton icon={isSequence ? 'arrow-left' : 'arrow-up'} tip={t(isSequence ? 'diagrams.move_left' : 'diagrams.move_up')} onClick={() => change((_, d) => reorder(d, node.id, placeInRow(d, node.id) - 1))} />
          <IconButton icon={isSequence ? 'arrow-right' : 'arrow-down'} tip={t(isSequence ? 'diagrams.move_right' : 'diagrams.move_down')} onClick={() => change((_, d) => reorder(d, node.id, placeInRow(d, node.id) + 1))} />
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
