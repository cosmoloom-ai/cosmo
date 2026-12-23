import { type KeyboardEvent, useEffect, useState } from 'react'
import type { ReadName } from '../../../shared/trees'
import type { NewTreeForm } from '../../../shared/worktrees'
import { Button } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Field } from '../../kit/field'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import type { Overlays } from '../../lib/nav'
import { StartsFrom } from '../launcher/where'
import styles from './worktrees.module.css'

interface NewTreeProps {
  root: string
  first?: NonNullable<Overlays['worktree']['create']>
}

/** Makes a worktree: Enter in the empty field is enough. A name, an emoji (`:rocket:`), a pull request (`#12` or its address). */
export function NewTree({ root, first = {} }: NewTreeProps) {
  const [name, setName] = useState(first.pr === undefined ? (first.name ?? '') : `#${first.pr}`)
  const [from, setFrom] = useState<string | null>(first.from ?? null)
  const [form, setForm] = useState<NewTreeForm>()
  const [setup, setSetup] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [read, setRead] = useState<ReadName>({ pull: first.pr ?? null, branch: '', emoji: [] })
  useEffect(() => {
    let current = true
    void attempt(() => api.worktrees.form(root)).then((next) => current && setForm(next))
    return () => {
      current = false
    }
  }, [root])
  useEffect(() => {
    let current = true
    void api.trees.readName(name).then((next) => current && setRead(next), () => {})
    return () => {
      current = false
    }
  }, [name])

  const { pull, branch, emoji } = read
  const commands = form?.setup.commands ?? []
  const runs = (policy = form?.setup.policy): boolean => setup ?? policy === 'run'
  const start = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const made = await attempt(async () => {
      // Enter may be faster than the last look at the name, and than the form.
      const [{ pull: pr }, { setup: script }] = await Promise.all([api.trees.readName(name), form ?? api.worktrees.form(root)])
      return api.worktrees.create(root, { name: pr === null ? name.trim() : '', from: from ?? '', pr, issue: first.issue ?? null, parent: null, status: first.status, setup: script.commands.length === 0 || runs(script.policy) })
    }, t('launch.failed'))
    setBusy(false)
    if (made !== undefined) setName('')
  }
  const sync = (): Promise<void | undefined> => attempt(async () => {
    setBusy(true)
    try {
      const { behind } = form!
      const { backup, undo } = await api.worktrees.syncBase(root)
      setForm({ ...form!, behind: null })
      toast({ title: t('wt.synced', { branch: behind!.local, backup }), tone: 'ok', stay: 10_000, actions: [{ label: t('wt.undo'), run: () => void attempt(() => api.review.undo(undo)) }] })
    } finally {
      setBusy(false)
    }
  })
  const takeEmoji = ([, sign]: [string, string]): void => setName(name.replace(/:[a-z0-9_+-]*$/i, `${sign} `))
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || event.shiftKey || !emoji[0]) return
    event.preventDefault()
    takeEmoji(emoji[0])
  }
  return (
    <section className={styles.make} aria-label={t('worktrees.new')}>
      <div className={styles.makeRow}>
        <Field
          autoFocus data-testid="tree-name" icon={pull === null ? 'plus' : 'git-pull-request'} className={styles.name} aria-label={t('worktrees.name')} placeholder={t('worktrees.name_hint')} value={name} onChange={setName}
          onEnter={() => void start()} onEscape={name ? () => setName('') : undefined} onKeyDown={onKeyDown}
        />
        {pull === null && <span className={styles.from} data-known={form !== undefined || from !== null || undefined}><StartsFrom root={root} branch={form?.base ?? null} value={from} onChange={setFrom} side="bottom" /></span>}
        <Button kind="primary" disabled={busy} onClick={() => void start()}>{t('wt.create')}</Button>
      </div>
      <div className={styles.makeHint}>
        {emoji.length > 0 ? emoji.slice(0, 6).map((one) => <button key={one[0]} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => takeEmoji(one)}>{one[1]} {one[0]}</button>)
          : pull !== null ? <span>{t('worktrees.of_pull', { n: pull })}</span>
          : name.trim() ? <span>{t('worktrees.branch_will_be', { branch })}</span> : <span>{t('worktrees.name_free')}</span>}
        {commands.length > 0 && form?.setup.policy !== 'skip' && <CheckBox on={runs()} onChange={setSetup}><span data-tip={commands.join('\n')}>{t('wt.run_setup')}</span></CheckBox>}
      </div>
      {form?.behind && from === null && pull === null && (
        <div className={styles.behind}><span>{t('worktrees.behind', { branch: form.behind.local, remote: form.behind.remote, n: form.behind.commits })}</span><Button small disabled={busy} onClick={() => void sync()}>{t('wt.sync')}</Button></div>
      )}
    </section>
  )
}
