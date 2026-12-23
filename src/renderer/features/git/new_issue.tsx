import { useState } from 'react'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Select } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useDraft } from './talk'
import { useRead } from './use_read'

interface NewIssueProps {
  root: string
  cwd: string
  source: string
  /** `Linear`. */
  name: string
  /** What the list is narrowed to: it most likely belongs there. */
  group: string | null
  pick: (id: string) => void
  onClose: () => void
}

/** A new issue in a tracker. What is written stays until it is created. */
export function NewIssueDialog({ root, cwd, source, name, group: first, pick, onClose }: NewIssueProps) {
  const [title, setTitle] = useDraft(`new issue ${root} ${source}`)
  const [body, setBody] = useDraft(`new issue ${root} ${source} body`)
  const [chosen, setChosen] = useState(first)
  const [type, setType] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const at = { root, cwd, source }
  const { value: groups, error: unread } = useRead(`${cwd}\0${source}`, () => api.forge.groups(at))
  const group = groups?.find(({ id }) => id === chosen)?.id ?? groups?.[0]?.id ?? null
  const { value: types } = useRead(group === null ? null : `${source}\0${group}`, () => api.forge.types(at, group!))
  const kind = types?.includes(type ?? '') ? type : (types?.[0] ?? null)
  const ready = group !== null && types !== null && title.trim() !== '' && !busy
  const create = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const made = await api.forge.createIssue(at, { group, title: title.trim(), body: body.trim(), type: kind })
      setTitle('')
      setBody('')
      onClose()
      toast({ title: t('int.created', { key: made.name }), tone: 'ok' })
      pick(made.id)
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog keep title={`${t('int.new_issue')} · ${name}`} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!ready} onClick={() => void create()}>{t('int.create')}</Button></>}>
      <div className="col gap12">
        {!groups && !unread && <Busy>{t('git.loading')}</Busy>}
        {groups && (
          <Labelled label={t(source === 'linear' ? 'int.pick_team' : 'int.pick_project')}>
            <Select name={t(source === 'linear' ? 'int.pick_team' : 'int.pick_project')} value={group} options={groups.map(({ id, name: label, key }) => ({ value: id, label, hint: key !== label ? key : undefined }))} onChange={setChosen} />
          </Labelled>
        )}
        {types && types.length > 1 && <Labelled label={t('int.type')}><Select name={t('int.type')} value={kind} options={types.map((one) => ({ value: one, label: one }))} onChange={setType} /></Labelled>}
        <Labelled label={t('issue.title')}><Field autoFocus value={title} onChange={setTitle} onEnter={() => void create()} /></Labelled>
        <Labelled label={t('issue.body')}><TextArea rows={6} maxRows={16} value={body} onChange={setBody} /></Labelled>
        {(error ?? unread) && <Note tone="err">{error ?? unread}</Note>}
      </div>
    </Dialog>
  )
}
