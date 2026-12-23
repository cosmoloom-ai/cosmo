import type { KeyboardEvent } from 'react'
import type { Letter } from '../../../shared/inbox'
import { Button, IconButton } from '../../kit/button'
import { Markdown } from '../../kit/markdown'
import { AgentGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openOverlay, showWorkspace } from '../../lib/nav'
import { answerByKey, AskAnswers, AskText } from '../work/asks'
import { openWork, useWork } from '../work/work'
import { flat } from '../../../shared/work'
import styles from './inbox.module.css'

const REPLY = { true: 'inbox.said_yes', false: 'inbox.said_no' } as const

/** One of them in full, with everything that can be done about it. */
export function LetterView({ letter, onClose }: { letter: Letter; onClose: () => void }) {
  const { root, id, run_id, from, agent, created, archived, waits, kind, reply, verdict } = letter
  const full = useLive(live.inbox.letter, { root, id })
  const work = useWork()
  const session = run_id && work ? flat(work).find((one) => one.root === root && one.id === run_id) : undefined
  const ask = full?.ask
  const about = { root, agent: session?.agent ?? ('claude_code' as const) }
  const send = (text: string): Promise<unknown> => attempt(() => api.inbox.answer(root, id, kind, text), t('ask.failed'))
  // Without a subject of its own the first line stands for it, and is not said twice.
  const [first, ...more] = full?.body.trim().split('\n') ?? []
  const rest = first?.trim() === letter.title.trim() ? more.join('\n').trim() : full?.body
  // Where it went wrong is where it is fixed.
  const fix = (): void => {
    showWorkspace(root)
    openOverlay('launcher', { prefill: [letter.title.trim(), rest].filter(Boolean).join('\n\n') })
  }
  const key = (event: KeyboardEvent): void => {
    if (ask) answerByKey(event, about, ask, kind !== 'decision')
  }
  return (
    <article className={styles.letter} tabIndex={0} aria-label={letter.title} onKeyDown={key}>
      <header>
        {agent && <AgentGlyph agent={agent} size={18} />}
        <span className="cut">{from}</span>
        <time>{ago(created)}</time>
        <span className="grow" />
        {kind !== 'decision' && !waits && <IconButton icon={archived ? 'undo-2' : 'archive'} tip={t(archived ? 'inbox.unarchive' : 'inbox.archive')} onClick={() => attempt(() => api.inbox.archive(root, id, !archived))} />}
        {kind !== 'decision' && !waits && <IconButton icon="trash" tip={t('inbox.delete')} onClick={() => attempt(() => api.inbox.remove(root, id))} />}
        {kind === 'error' && <Button small icon="sparkles" onClick={fix}>{t('inbox.fix')}</Button>}
        {session && <Button small onClick={() => { onClose(); openWork(session) }}>{t('inbox.open_session')}</Button>}
      </header>
      {full && (
        <div className={styles.body}>
          {ask ? <AskText work={about} ask={ask} /> : <>
            <h3>{letter.title}</h3>
            {rest && <Markdown text={rest} />}
          </>}
          {(verdict !== null || reply) && <p className={styles.reply}><small>{t('inbox.your_answer')}</small>{verdict === null ? reply : t(REPLY[`${verdict}`])}</p>}
        </div>
      )}
      {ask && <footer>{kind === 'decision' ? <AskAnswers work={about} ask={ask} send={send} /> : <AskAnswers work={about} ask={ask} keys />}</footer>}
    </article>
  )
}
