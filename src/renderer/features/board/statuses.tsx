import { useState } from 'react'
import { COLORS, ICONS } from '../../../core/workspace_lanes'
import type { Lane } from '../../../shared/board'
import { Button, IconButton } from '../../kit/button'
import { confirm } from '../../kit/confirm'
import { Confirm, Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuTitle, Select } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { LANE_COLORS, LANE_ICONS, LaneSign, laneName } from '../worktrees/status'
import styles from './board.module.css'
import type { Card } from './model'

interface StatusesProps {
  lanes: readonly Lane[]
  cards: readonly Card[]
  onClose: () => void
}

/** The statuses a worktree can have: their names, looks and order, new ones, and where cards go when one is taken away. */
export function Statuses({ lanes, cards, onClose }: StatusesProps) {
  const [name, setName] = useState('')
  const [leaving, setLeaving] = useState<Lane | null>(null)
  const inLane = (id: string): Card[] => cards.filter(({ lane }) => lane === id)
  const add = (): void => {
    if (!name.trim()) return
    void attempt(() => api.board.add(name)).then(() => setName(''))
  }
  const take = (lane: Lane): void => (inLane(lane.id).length ? setLeaving(lane) : void attempt(() => api.board.remove(lane.id, lanes.find(({ id }) => id !== lane.id)!.id, {})))
  const reset = (): void => confirm({ title: t('board.reset_ask'), text: t('board.reset_text'), action: t('board.reset'), danger: true, run: () => api.board.reset() })
  return (
    <Dialog title={t('board.statuses')} width={520} onClose={onClose} footer={<><Button kind="ghost" className="start" onClick={reset}>{t('board.reset')}</Button><Button onClick={onClose}>{t('common.close')}</Button></>}>
      <div className={styles.statuses}>
        <p className="dim">{t('board.statuses_hint')}</p>
        {lanes.map((lane, n) => (
          <div key={lane.id} role="group" aria-label={laneName(lane)}>
            <LookPick lane={lane} />
            <NameField lane={lane} />
            <small>{inLane(lane.id).length || ''}</small>
            <IconButton icon="arrow-up" tip={t('board.up')} disabled={n === 0} onClick={() => attempt(() => api.board.move(lane.id, n - 1))} />
            <IconButton icon="arrow-down" tip={t('board.down')} disabled={n === lanes.length - 1} onClick={() => attempt(() => api.board.move(lane.id, n + 1))} />
            <IconButton icon="trash" tip={t('board.remove_status')} disabled={lanes.length === 1} onClick={() => take(lane)} />
          </div>
        ))}
        <div className={styles.add}><Field icon="plus" aria-label={t('board.new_status')} placeholder={t('board.new_status')} value={name} onChange={setName} onEnter={add} /><Button disabled={!name.trim()} onClick={add}>{t('common.add')}</Button></div>
      </div>
      {leaving && <TakeAway lane={leaving} cards={inLane(leaving.id)} others={lanes.filter(({ id }) => id !== leaving.id)} onClose={() => setLeaving(null)} />}
    </Dialog>
  )
}

/** Saved on Enter and when the field is left; an empty name changes nothing. */
function NameField({ lane }: { lane: Lane }) {
  const [text, setText] = useState<string | null>(null)
  const save = (): void => {
    if (text?.trim() && text.trim() !== laneName(lane)) void attempt(() => api.board.edit(lane.id, { label: text }))
    setText(null)
  }
  return <Field aria-label={t('board.status_name')} value={text ?? laneName(lane)} onChange={setText} onEnter={save} onBlur={save} onEscape={text === null ? undefined : () => setText(null)} />
}

/** The colours one can tell apart. */
const TONES = COLORS.filter((color, n) => COLORS.findIndex((other) => LANE_COLORS[other] === LANE_COLORS[color]) === n)

function LookPick({ lane }: { lane: Lane }) {
  const edit = (patch: Partial<Lane>): Promise<void | undefined> => attempt(() => api.board.edit(lane.id, patch))
  const tone = LANE_COLORS[lane.color as keyof typeof LANE_COLORS]
  return (
    <Menu role="dialog" className={styles.looks} trigger={<button type="button" className={styles.look} aria-label={t('board.look')} data-tip={t('board.look')}><LaneSign lane={lane} size={16} /></button>}>
      <MenuTitle>{t('board.icon')}</MenuTitle>
      <div role="radiogroup" aria-label={t('board.icon')}>
        {ICONS.map((icon) => <button key={icon} type="button" role="radio" aria-checked={icon === lane.icon} aria-label={t(`board.icon_${icon.replaceAll('-', '_')}`)} data-tip={t(`board.icon_${icon.replaceAll('-', '_')}`)} onClick={() => void edit({ icon })}><Icon name={LANE_ICONS[icon]} color={tone} size={16} /></button>)}
      </div>
      <MenuTitle>{t('board.color')}</MenuTitle>
      <div role="radiogroup" aria-label={t('board.color')}>
        {TONES.map((color) => <button key={color} type="button" role="radio" aria-checked={LANE_COLORS[color] === tone} aria-label={t(`board.color_${color}`)} data-tip={t(`board.color_${color}`)} onClick={() => void edit({ color })}><i style={{ background: LANE_COLORS[color] }} /></button>)}
      </div>
    </Menu>
  )
}

/** A status goes that worktrees have: where do they go? */
function TakeAway({ lane, cards, others, onClose }: { lane: Lane; cards: readonly Card[]; others: readonly Lane[]; onClose: () => void }) {
  const [to, setTo] = useState(others[0]!.id)
  const folders: Record<string, string[]> = {}
  for (const { root, id } of cards) (folders[root] ??= []).push(id)
  return (
    <Confirm title={t('board.remove_ask', { status: laneName(lane) })} text={cards.length === 1 ? t('board.remove_where_one') : t('board.remove_where', { n: cards.length })} action={t('board.remove_status')} danger onConfirm={() => api.board.remove(lane.id, to, folders)} onClose={onClose}>
      <Select name={t('board.remove_to')} value={to} onChange={setTo} options={others.map((one) => ({ value: one.id, label: laneName(one), lead: <LaneSign lane={one} /> }))} />
    </Confirm>
  )
}
