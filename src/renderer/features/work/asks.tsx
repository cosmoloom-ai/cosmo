import { type KeyboardEvent, useState } from 'react'
import type { Ask, Work } from '../../../shared/work'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { t } from '../../lib/i18n'
import styles from './asks.module.css'
import { answer, askTitle, decide, isDecision } from './work'

/**
 * Y and N answer, and a number takes one of the answers offered, unless something is being written. One press is one answer: a key held
 * down would also answer what is asked next. `showsOptions`: the user sees them, with their numbers.
 */
export function answerByKey(event: KeyboardEvent, work: Pick<Work, 'root'>, ask: Ask | undefined, showsOptions = true): void {
  if (!ask || event.repeat || event.metaKey || event.ctrlKey || event.altKey || /^(input|textarea)$/i.test((event.target as Element).tagName)) return
  const key = event.key.toLowerCase()
  const option = showsOptions && !isDecision(ask) && /^[1-9]$/.test(key) ? ask.options[Number(key) - 1] : undefined
  if (option === undefined && !(isDecision(ask) && (key === 'y' || key === 'n'))) return
  event.preventDefault()
  event.stopPropagation()
  void (option === undefined ? decide(work, ask, key === 'y') : answer(work, ask, option))
}

/** What an agent asks, in words: who wants what, and the command, the file or the question itself. */
export function AskText({ work, ask }: { work: Pick<Work, 'agent'>; ask: Ask }) {
  if (ask.kind === 'question') return <p className={styles.question}>{ask.text}</p>
  const what = ask.kind === 'permission' ? ask.text : ask.command
  return (
    <>
      <p className={styles.title}>{askTitle(ask, work.agent)}</p>
      {ask.kind === 'approval' && !(what && ask.text.trim() === `\`${what}\``) && <p className={styles.question}>{ask.text}</p>}
      {what && <pre className={styles.what}>{what}</pre>}
    </>
  )
}

/** What the user can say to it: yes and no, the answers it offers, or words of their own. */
export function AskAnswers({ work, ask, small, keys, send = (text) => answer(work, ask, text) }: { work: Pick<Work, 'root'>; ask: Ask; small?: boolean; keys?: boolean; send?: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  // The first answer counts; the card goes as soon as the agent has it.
  const once = (work: () => Promise<unknown>): void => {
    setSent(true)
    void work().finally(() => setSent(false))
  }
  if (isDecision(ask)) {
    return (
      <>
        <Button kind="answer" small={small} disabled={sent} onClick={() => once(() => decide(work, ask, true))}>{t('ask.allow')}{keys && <kbd>Y</kbd>}</Button>
        <Button kind="ghost" small={small} disabled={sent} onClick={() => once(() => decide(work, ask, false))}>{t('ask.deny')}{keys && <kbd>N</kbd>}</Button>
      </>
    )
  }
  const write = (): void => {
    if (text.trim() && !sent) once(() => send(text.trim()))
  }
  return (
    <div className={styles.answers}>
      {ask.options.length > 0 && <div className={styles.options}>{ask.options.map((option, i) => <Button key={option} disabled={sent} onClick={() => once(() => send(option))}>{option}{keys && i < 9 && <kbd>{i + 1}</kbd>}</Button>)}</div>}
      <Field
        value={text} onChange={setText} onEnter={write} disabled={sent} placeholder={t(ask.options.length ? 'ask.reply_other' : 'ask.reply')} aria-label={t('ask.reply')}
        end={text.trim() && <IconButton icon="arrow-up" size={24} tip={t('ask.send')} onClick={write} />}
      />
    </div>
  )
}

/** Yes and no on a row of a list, where its age stands otherwise. */
export function AskButtons({ work, ask }: { work: Work; ask: Ask }) {
  return (
    <>
      <button type="button" className={styles.yes} data-tip={`${t('ask.allow')} · Y`} aria-label={t('ask.allow')} onClick={() => decide(work, ask, true)}><Icon name="check" size={13} /></button>
      <button type="button" className={styles.no} data-tip={`${t('ask.deny')} · N`} aria-label={t('ask.deny')} onClick={() => decide(work, ask, false)}><Icon name="x" size={13} /></button>
    </>
  )
}
