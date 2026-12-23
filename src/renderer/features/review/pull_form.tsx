import { useEffect, useRef, useState } from 'react'
import type { NewPull, PullForm as Form } from '../../../shared/hosting'
import type { Checkout } from '../../../shared/review'
import { Button } from '../../kit/button'
import { CheckBox, Switch } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled, TextArea } from '../../kit/field'
import { Select } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Muted, Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { showPull } from '../git/places'
import styles from './review.module.css'

/** What was written so far, by checkout: the page around the form can go, as when the window gets narrow. */
const written = new Map<string, { branch: string; pull: NewPull }>()

/** A new pull request for the checkout's branch: filled in from its commits, written by an agent when asked. */
export function PullForm({ at, onClose }: { at: Checkout; onClose: () => void }) {
  const { root, cwd } = at
  const key = `${root}\n${cwd}`
  const [form, setForm] = useState<Form | null>(null)
  const [pull, setPull] = useState<NewPull | null>(null)
  const [busy, setBusy] = useState<'write' | 'open' | null>(null)
  const [below, setBelow] = useState<Form['below']>(null)
  const [stacked, setStacked] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** The words the form had from the commits. */
  const filled = useRef<Pick<NewPull, 'title' | 'body'> | null>(null)
  useEffect(() => {
    api.hosting.form({ root, cwd }).then((found) => {
      setForm(found)
      filled.current = { title: found.title, body: found.body }
      const before = written.get(key)
      setPull(before?.branch === found.branch ? before.pull : { title: found.title, body: found.body, base: found.base, draft: found.draft })
    }, (reason: Error) => setError(reason.message))
  }, [root, cwd, key])
  useEffect(() => {
    if (form && pull) written.set(key, { branch: form.branch, pull })
  }, [key, form, pull])
  const close = (): void => {
    written.delete(key)
    onClose()
  }
  const base = pull?.base
  useEffect(() => {
    if (base === undefined) return
    let gone = false
    void attempt(() => api.hosting.onBase({ root, cwd }, base)).then((found) => {
      if (gone || !found) return
      setBelow(found.below)
      const { title, body } = found
      const old = filled.current
      filled.current = { title, body }
      // What the user or an agent wrote stays.
      if (old) setPull((now) => now && { ...now, title: now.title === old.title ? title : now.title, body: now.body === old.body ? body : now.body })
    })
    return () => void (gone = true)
  }, [root, cwd, base])

  const change = (part: Partial<NewPull>): void => setPull((now) => now && { ...now, ...part })
  const write = async (): Promise<void> => {
    if (!pull) return
    setBusy('write')
    const text = await attempt(() => api.hosting.write(at, pull))
    if (text) change({ title: text.title, body: text.body })
    setBusy(null)
  }
  const open = async (): Promise<void> => {
    if (!pull?.title.trim() || busy) return
    setBusy('open')
    setError(null)
    try {
      const { number, url, unstacked } = await api.hosting.open(at, pull, stacked ? (below?.number ?? null) : null)
      close()
      toast({ title: t('sc.pr_created', { n: number }), tone: 'ok', actions: [
        { label: t('common.open'), run: () => void showPull(at, `github:${number}`) },
        { label: t('git.open_browser'), run: () => void api.app.openLink(url) }
      ] })
      if (unstacked !== null) toast({ title: t('pr.stack_failed', { n: number, err: unstacked }), tone: 'err' })
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(null)
    }
  }
  return (
    <Dialog
      keep title={t('step.open_pr')} width={600} onClose={close}
      footer={<>
        <Button className="start" kind="ghost" icon="wand-sparkles" disabled={!pull || busy !== null} onClick={() => void write()}>{t('review.write_it')}</Button>
        <Button kind="ghost" onClick={close}>{t('common.cancel')}</Button>
        <Button kind="primary" disabled={!pull?.title.trim() || busy !== null} onClick={() => void open()}>{t(pull?.draft ? 'review.open_draft' : 'step.open_pr')}</Button>
      </>}
    >
      {error && <Note tone="err">{error}</Note>}
      {form && pull && (
        <div className={styles.form}>
          <div className={styles.formRow}>
            <code className="cut">{form.branch}</code><span className="dim">{t('review.into')}</span>
            <Select className={styles.base} name={t('sc.pick_base')} value={pull.base} options={form.bases.map((name) => ({ value: name, label: name }))} onChange={(name) => change({ base: name })} />
            <span className="grow" />
            <Switch on={pull.draft} onChange={(draft) => change({ draft })}>{t('git.draft_pr')}</Switch>
          </div>
          <Field autoFocus aria-label={t('sc.pr_title')} placeholder={t('sc.pr_title')} value={pull.title} onChange={(title) => change({ title })} onEnter={() => void open()} />
          <Labelled label={t('review.description')}><TextArea rows={9} maxRows={18} value={pull.body} onChange={(body) => change({ body })} /></Labelled>
          {below && <CheckBox on={stacked} onChange={setStacked}>{t('pr.stack_above', { n: below.number, title: below.title })}</CheckBox>}
          {form.first.commit > 0 && <Muted>{t('review.stays_here', { n: form.first.commit })}</Muted>}
          {busy ? <Busy>{t(busy === 'write' ? 'review.writing' : form.first.push ? 'review.pushing_first' : 'review.opening')}</Busy> : form.first.push && <Muted>{t('review.push_first')}</Muted>}
        </div>
      )}
    </Dialog>
  )
}
