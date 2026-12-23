import { useEffect, useState } from 'react'
import type { CardPr } from '../../../core/worktree_create'
import type { Checkout, InnerRepository, Together } from '../../../shared/review'
import { Button } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { TextArea } from '../../kit/field'
import { WorkingDots } from '../../kit/status'
import { Cut, Note, Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { STEP_TOAST, tellDone } from './steps'
import styles from './review.module.css'

const hasFiles = ({ files }: InnerRepository): boolean => (files ?? 0) > 0
/** A branch the remote does not know has all of its commits to push. */
const canPush = ({ branch, ahead }: InnerRepository): boolean => branch !== null && ahead !== 0

/** One commit message, and one push, for several repositories of a folder. */
export function AllRepositories({ at, repositories, onClose }: { at: Checkout; repositories: readonly InnerRepository[]; onClose: () => void }) {
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<'commit' | 'push' | null>(null)
  const [failed, setFailed] = useState<Together['failed']>([])
  const [pulls, setPulls] = useState<Record<string, CardPr>>({})
  useEffect(() => {
    let current = true
    void api.review.pullsOfAll(at).then((found) => current && setPulls(found), () => {})
    return () => {
      current = false
    }
  }, [at.root, at.cwd])
  const picked = repositories.filter(({ path }) => !left.has(path))
  const [toCommit, toPush] = [picked.filter(hasFiles), picked.filter(canPush)]

  const during = async (what: 'commit' | 'push', work: () => Promise<Together>): Promise<void> => {
    setBusy(what)
    try {
      const { done, failed, undo } = await work()
      setFailed(failed)
      if (done.length > 0) tellDone(t(what === 'commit' ? 'tf.committed' : 'tf.pushed', { n: done.length }), undo, { id: STEP_TOAST, detail: done.join(', ') })
      if (what === 'commit' && failed.length === 0) setMessage('')
    } catch (error) {
      setFailed([{ id: '', why: (error as Error).message }])
    }
    setBusy(null)
  }
  const commit = (): void => void (message.trim() && toCommit.length > 0 && !busy && during('commit', () => api.review.commitAll(at, toCommit.map(({ path }) => path), message)))
  const flip = (path: string, on: boolean): void => setLeft((now) => new Set(on ? [...now].filter((other) => other !== path) : [...now, path]))
  return (
    <Dialog
      keep title={t('tf.all_repos')} width={560} onClose={onClose}
      footer={<>
        <Button disabled={busy !== null || toPush.length === 0} onClick={() => void during('push', () => api.review.pushAll(at, toPush.map(({ path }) => path)))}>{busy === 'push' && <WorkingDots />}{t('review.push_in', { n: toPush.length })}</Button>
        <Button kind="primary" disabled={busy !== null || !message.trim() || toCommit.length === 0} onClick={commit}>{busy === 'commit' && <WorkingDots />}{t('review.commit_in', { n: toCommit.length })}</Button>
      </>}
    >
      <div className="col gap12">
        <TextArea
          autoFocus rows={2} maxRows={8} value={message} onChange={setMessage} aria-label={t('sc.message_placeholder')} placeholder={t('sc.message_placeholder')}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
            event.preventDefault()
            commit()
          }}
        />
        <div className={styles.repositories}>
          {repositories.map((one) => {
            const { id, path, branch, files, ahead } = one
            const why = failed.find((other) => other.id === id)?.why
            const stands = [files === null ? t('review.no_git') : files > 0 ? t('changes.files', { n: files }) : t('tf.clean'), ...(files === null || !canPush(one) ? [] : [ahead === null ? t('review.not_pushed_yet') : t('review.to_push', { n: ahead })])]
            return (
              <div key={path}>
                <CheckBox on={!left.has(path)} onChange={(on) => flip(path, on)} disabled={busy !== null}>{id}</CheckBox>
                {branch && <code className="cut dim">{branch}</code>}
                <span className="grow" />
                {pulls[path] && <PullOf pull={pulls[path]} />}
                <span className="fixed dim">{stands.join(' · ')}</span>
                {why && <p role="alert"><Cut>{why}</Cut></p>}
              </div>
            )
          })}
        </div>
        {failed.filter(({ id }) => id === '').map(({ why }) => <Note key={why} tone="err">{why}</Note>)}
      </div>
    </Dialog>
  )
}

/** Its open pull request; the colour says how the checks stand. */
function PullOf({ pull: { number, url, failed, pending } }: { pull: CardPr }) {
  const [tone, checks] = failed > 0 ? ['err' as const, t('pr.checks_failing')] : pending > 0 ? ['info' as const, t('pr.checks_pending')] : ['neutral' as const, url]
  return <button type="button" aria-label={`#${number}, ${checks}`} data-tip={checks} onClick={() => void attempt(() => api.app.openLink(url))}><Tag tone={tone}>#{number}</Tag></button>
}
