import { useEffect, useState } from 'react'
import type { QuickCommand } from '../../../core/term_settings'
import { Button, IconButton } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Field } from '../../kit/field'
import { Setting, SettingGroup } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { inSight } from './page'
import styles from './terminal.module.css'

/** A command line with a name. `enter`, where there is a choice: whether it runs at once or is only typed. */
interface Named {
  label: string
  command: string
  enter?: boolean
}

interface ListProps<T extends Named> {
  title: string
  hint?: string
  /** What the search of the settings finds it by. */
  name?: string
  commands: readonly T[]
  /** What a new one starts from. */
  fresh: T
  onChange: (commands: T[]) => void
}

/** Commands that are kept in a list and changed in place. */
export function CommandList<T extends Named>({ title, hint, name, commands, fresh, onChange }: ListProps<T>) {
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const save = (next: T[]): void => {
    setEditing(null)
    onChange(next)
  }
  return (
    <SettingGroup name={name} title={title} hint={hint} action={editing === null && <Button small icon="plus" onClick={() => setEditing('new')}>{t('tset.qc_add')}</Button>}>
      {commands.map((command, i) => (i === editing
        ? <Form key={i} from={command} onCancel={() => setEditing(null)} onSave={(next) => save(commands.with(i, next))} />
        : (
          <Setting key={i} label={command.label || command.command} hint={command.label ? <code>{command.command}</code> : undefined}>
            {command.enter === false && <Tag>{t('tset.qc_typed')}</Tag>}
            <IconButton icon="pencil" tip={t('tset.qc_edit')} onClick={() => setEditing(i)} />
            <IconButton icon="trash" tip={t('tset.qc_remove')} onClick={() => save(commands.toSpliced(i, 1))} />
          </Setting>
        )))}
      {editing === 'new' && <Form from={fresh} onCancel={() => setEditing(null)} onSave={(next) => save([...commands, next])} />}
    </SettingGroup>
  )
}

export const QUICK: QuickCommand = { label: '', command: '', enter: true }

/** The commands kept in the project itself. */
export function ProjectCommands({ root, title }: { root: string; title: string }) {
  const [read, setRead] = useState<{ root: string; commands: QuickCommand[] } | null>(null)
  useEffect(() => {
    let current = true
    void attempt(async () => {
      const commands = await api.terminalSettings.projectCommands(root)
      if (current) setRead({ root, commands })
    })
    return () => void (current = false)
  }, [root])
  if (read?.root !== root) return null
  const change = (commands: QuickCommand[]): void => void attempt(async () => {
    await api.terminalSettings.saveProjectCommands(root, commands)
    setRead({ root, commands })
  })
  return <CommandList fresh={QUICK} title={title} hint={t('tset.qc_project_hint')} commands={read.commands} onChange={change} />
}

function Form<T extends Named>({ from, onSave, onCancel }: { from: T; onSave: (command: T) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(from)
  const { label, command, enter } = draft
  const set = (change: Partial<Named>): void => setDraft({ ...draft, ...change })
  const ready = command.trim() !== ''
  const save = (): void => {
    if (ready) onSave({ ...draft, label: label.trim(), command: command.trim() })
  }
  return (
    <div ref={inSight} className={styles.form} data-testid="quick-command-form">
      <label>{t('tset.qc_command')}<Field autoFocus className="mono" placeholder="git status" value={command} onChange={(value) => set({ command: value })} onEnter={save} onEscape={onCancel} /></label>
      <label>{t('tset.qc_label')}<Field placeholder={command || t('tset.qc_label_hint')} value={label} onChange={(value) => set({ label: value })} onEnter={save} onEscape={onCancel} /></label>
      <div>
        {enter !== undefined && <CheckBox on={enter} onChange={(on) => set({ enter: on })}>{t('tset.qc_enter')}</CheckBox>}
        <span className="grow" />
        <Button small kind="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button small kind="primary" disabled={!ready} onClick={save}>{t('tset.qc_save')}</Button>
      </div>
    </div>
  )
}
