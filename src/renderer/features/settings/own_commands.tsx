import { useState } from 'react'
import type { CustomCommand } from '../../../core/keybindings'
import { chordToFile, showChord } from '../../../shared/chord'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Field } from '../../kit/field'
import { Setting, SettingGroup } from '../../kit/setting'
import { Kbd } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { MAC } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { alsoDoes } from '../../lib/keymap'
import { Keys } from './key_recorder'
import { inSight } from './page'
import styles from './shortcuts.module.css'

type Draft = Omit<CustomCommand, 'chord'> & { chord: CustomCommand['chord'] | null }
const NEW: Draft = { chord: null, command: '', description: '', in_terminal: true, plugin_action: false }

/** Command lines, and actions of plugins, that the user gave keys. */
export function OwnCommands({ commands }: { commands: readonly CustomCommand[] }) {
  /** The one that is being written: its place in the list, or a new one. */
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const change = (before: CustomCommand | null, next: CustomCommand | null): void => void attempt(async () => {
    await api.keys.setCommand(before, next)
    setEditing(null)
  })
  return (
    <SettingGroup name="keys.commands" hint={t('keys.commands_hint')} action={editing === null && <Button small icon="plus" onClick={() => setEditing('new')}>{t('keys.command_add')}</Button>}>
      {commands.map((command, i) => {
        if (i === editing) return <CommandForm key={i} from={command} onSave={(next) => change(command, next)} onCancel={() => setEditing(null)} />
        const other = alsoDoes(command.chord, null)
        return (
          <Setting key={`${chordToFile(command.chord)} ${command.command}`} label={command.description || command.command} hint={other ? t('keys.also', { other }) : command.description ? <code>{command.command}</code> : undefined}>
            <Kbd>{showChord(command.chord, MAC)}</Kbd>
            <IconButton icon="pencil" tip={t('keys.command_edit')} onClick={() => setEditing(i)} />
            <IconButton icon="trash" tip={t('keys.command_remove')} onClick={() => change(command, null)} />
          </Setting>
        )
      })}
      {editing === 'new' && <CommandForm from={NEW} onSave={(next) => change(null, next)} onCancel={() => setEditing(null)} />}
    </SettingGroup>
  )
}

function CommandForm({ from, onSave, onCancel }: { from: Draft; onSave: (command: CustomCommand) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(from)
  const { chord, command, description, in_terminal, plugin_action } = draft
  const set = (change: Partial<Draft>): void => setDraft({ ...draft, ...change })
  const ready = chord !== null && command.trim() !== ''
  const save = (): void => {
    if (ready) onSave({ ...draft, chord, command: command.trim(), description: description.trim() })
  }
  const other = chord && alsoDoes(chord, null)
  return (
    <div ref={inSight} className={styles.form} data-testid="command-form">
      <label>{t(plugin_action ? 'keys.command_plugin' : 'keys.command_line')}<Field autoFocus className="mono" placeholder={plugin_action ? 'plugin.id.action' : 'npm run dev'} value={command} onChange={(value) => set({ command: value })} onEnter={save} onEscape={onCancel} /></label>
      <label>{t('keys.command_name')}<Field placeholder={command || t('keys.command_name_hint')} value={description} onChange={(value) => set({ description: value })} onEnter={save} onEscape={onCancel} /></label>
      <div>
        <Keys name={t('keys.command_keys')} chord={chord} empty={t('keys.command_choose')} onChange={(next) => set({ chord: next })} />
        {!plugin_action && <Segments label={t('keys.command_where')} value={in_terminal ? 'terminal' : 'alone'} onChange={(where) => set({ in_terminal: where === 'terminal' })} items={[{ value: 'terminal', label: t('keys.command_terminal') }, { value: 'alone', label: t('keys.command_alone') }]} />}
        <span className="grow" />
        <Button small kind="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button small kind="primary" disabled={!ready} onClick={save}>{t('keys.command_save')}</Button>
      </div>
      {other && <p>{t('keys.also', { other })}</p>}
    </div>
  )
}
