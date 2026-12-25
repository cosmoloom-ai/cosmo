import { BUSES, IFACES, pinNames } from '../../../../core/diagrams/hw'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type Edge, type EdgeData } from '../../../../core/diagrams/model'
import { terminalNames } from '../../../../core/diagrams/terminals'
import { Button, IconButton } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { t, textOr } from '../../../lib/i18n'
import type { Board } from '../editor/board'
import { placeInRow, reorder, reverse } from '../model/edits'
import { edgeFields } from '../model/fields'
import styles from './inspector.module.css'
import { ChoiceRow, TextRow } from './parts'

const MESSAGES = ['sync', 'async', 'reply', 'create'] as const
const edgeName = (type: string): string => textOr(`dedge.${type}`, type)

export function EdgeDetails({ board, doc, edge }: { board: Board; doc: Diagram; edge: Edge }) {
  const { editor } = board
  const change = (edit: (edge: Edge, d: Diagram) => void, key: string | null = null): void => {
    editor.change((d) => {
      const it = Diagram.edge(d, edge.id)
      if (it) edit(it, d)
    }, key && `${edge.id} ${key}`)
  }
  const set = (data: Partial<EdgeData>): void => change((e) => void Object.assign(e.data, data))
  const [source, target] = [Diagram.node(doc, edge.source), Diagram.node(doc, edge.target)]
  const kind = Diagram.kind(doc)
  const isSequence = doc.kind === 'uml-sequence'
  const known = (value: string | null | undefined, all: readonly string[]) => [...new Set([...(value ? [value] : []), ...all])].map((one) => ({ value: one, label: one }))
  const pin = (end: 'source' | 'target') => {
    const node = end === 'source' ? source : target
    const names = !node ? [] : Kind.isHardware(kind) ? pinNames(node) : terminalNames(node)
    if (!names.length) return null
    const name = end === 'source' ? 'sourcePin' : 'targetPin'
    return <ChoiceRow label={t(`diagrams.f_${end}_pin`)} value={edge.data[name] ?? ''} options={[{ value: '', label: t('diagrams.pin_none') }, ...known(edge.data[name], names)]} onChange={(value) => set({ [name]: value || undefined })} />
  }
  const go = (id: string): void => {
    editor.select([id])
    board.reveal([id])
  }
  const types = Kind.rules(kind).edges
  return (
    <>
      <div className={styles.fields}>
        <div className={styles.ends}>
          <button type="button" data-tip={source?.label} data-tip-when="cut" onClick={() => go(edge.source)}>{source?.label || edge.source}</button>
          <Icon name="arrow-right" size={13} />
          <button type="button" data-tip={target?.label} data-tip-when="cut" onClick={() => go(edge.target)}>{target?.label || edge.target}</button>
        </div>
        {types.length > 1 && <ChoiceRow label={t('diagrams.type')} value={edge.type} options={[...new Set([edge.type, ...types])].map((type) => ({ value: type, label: edgeName(type) }))} onChange={(type) => change((e) => void (e.type = type))} />}
        {edge.type === 'message' && <ChoiceRow label={t('diagrams.f_message_type')} value={edge.data.messageType ?? 'sync'} options={MESSAGES.map((type) => ({ value: type, label: t(`diagrams.msg_${type}`) }))} onChange={(messageType) => set({ messageType })} />}
        {edgeFields(edge).map((field) => <TextRow key={`${edge.id} ${field.key}`} name={field.key} form={field.form} value={field.read(edge)} onChange={(value) => change((e) => field.write(e, value), field.key)} />)}
        {edge.type === 'net' && <ChoiceRow label={t('diagrams.f_bus')} value={edge.data.bus ?? null} options={known(edge.data.bus, BUSES)} onChange={(bus) => set({ bus })} />}
        {edge.type === 'signal' && <ChoiceRow label={t('diagrams.f_iface')} value={edge.data.iface ?? null} options={known(edge.data.iface, IFACES)} onChange={(iface) => set({ iface })} />}
        {pin('source')}
        {pin('target')}
      </div>
      <div className={styles.more}>
        {isSequence && <IconButton icon="arrow-up" tip={t('diagrams.move_up')} onClick={() => change((_, d) => reorder(d, edge.id, placeInRow(d, edge.id) - 1))} />}
        {isSequence && <IconButton icon="arrow-down" tip={t('diagrams.move_down')} onClick={() => change((_, d) => reorder(d, edge.id, placeInRow(d, edge.id) + 1))} />}
        <Button small icon="arrow-left-right" data-testid="diagram-reverse" onClick={() => change((_, d) => reverse(d, edge.id))}>{t('diagrams.reverse')}</Button>
      </div>
    </>
  )
}
