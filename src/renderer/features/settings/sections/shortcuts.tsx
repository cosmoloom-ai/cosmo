import { useState } from 'react'
import { type Chord, chordId } from '../../../../shared/chord'
import { type CommandId, defaultChords, SHORTCUTS } from '../../../../shared/shortcuts'
import { Button, IconButton } from '../../../kit/button'
import { Setting, SettingGroup } from '../../../kit/setting'
import { Kbd, Note } from '../../../kit/text'
import { attempt, toast } from '../../../kit/toasts'
import { chordsOf, MAC, useKeyChanges } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { alsoDoes, GROUPS, keyGroups } from '../../../lib/keymap'
import { Keys } from '../key_recorder'
import { OwnCommands } from '../own_commands'
import { SettingsPage } from '../page'

export default function Shortcuts() {
  const file = useLive(live.keys.file, 'all')
  useKeyChanges()
  if (!file) return null
  const resetAll = (): void => void attempt(async () => {
    const kept = await api.keys.resetAll()
    toast({ title: kept ? t('keys.reset_done', { file: kept }) : t('keys.nothing_to_reset'), tone: 'ok' })
  })
  // The numbered ones and Allow and Deny stay as they are.
  const fixed = keyGroups().flatMap(({ rows }) => rows).filter(({ id }) => id === 'workspace.select' || id === 'session.select' || id === 'permission')
  return (
    <SettingsPage
      intro={t('keys.intro', { file: file.shown })}
      controls={<><Button small kind="ghost" onClick={() => attempt(() => api.keys.reveal())}>{t('keys.show_file')}</Button><Button small onClick={resetAll}>{t('keys.reset_all')}</Button></>}
    >
      {file.problems.length > 0 && <Note tone={file.problems.some(({ severity }) => severity === 'error') ? 'err' : 'wait'}>{file.problems.map(({ message }) => <div key={message}>{message}</div>)}</Note>}
      {GROUPS.map((group) => (
        <SettingGroup key={group} title={t(`shortcut.group_${group}`)}>
          {SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => <Row key={shortcut.id} id={shortcut.id} label={shortcut.label} own={defaultChords(shortcut, MAC)} />)}
          {group === 'agents' && fixed.map(({ id, label, keys }) => <Setting key={id} label={label}><Kbd>{keys}</Kbd></Setting>)}
        </SettingGroup>
      ))}
      <OwnCommands commands={file.commands} />
    </SettingsPage>
  )
}

const same = (a: readonly Chord[], b: readonly Chord[]): boolean => a.length === b.length && a.every((chord, i) => chordId(chord, MAC) === chordId(b[i]!, MAC))

/** One action with its keys: each is changed or removed by itself, and there may be several. */
function Row({ id, label, own }: { id: CommandId; label: string; own: readonly Chord[] }) {
  const [adding, setAdding] = useState(false)
  const chords = chordsOf(id)
  const name = t(label)
  const save = (next: readonly Chord[]): void => {
    setAdding(false)
    const once = next.filter((chord, i) => next.findIndex((other) => chordId(other, MAC) === chordId(chord, MAC)) === i)
    void attempt(() => api.keys.set(id, same(once, own) ? null : once))
  }
  const others = [...new Set(chords.map((chord) => alsoDoes(chord, id)).filter((other) => other !== null))]
  return (
    <Setting name={label} hint={others.length ? t('keys.also', { other: others.join(', ') }) : undefined}>
      {chords.map((chord, i) => <Keys key={chordId(chord, MAC)} name={name} chord={chord} onChange={(next) => save(chords.with(i, next))} onRemove={() => save(chords.toSpliced(i, 1))} />)}
      {adding
        ? <Keys recording name={name} chord={null} onChange={(next) => save([...chords, next])} onCancel={() => setAdding(false)} />
        : <IconButton icon="plus" size={24} tip={t('keys.add')} aria-label={t('keys.add_to', { name })} onClick={() => setAdding(true)} />}
      {!same(chords, own) && <IconButton icon="rotate-ccw" size={24} tip={t('keys.reset')} aria-label={t('keys.reset_of', { name })} onClick={() => save(own)} />}
    </Setting>
  )
}
