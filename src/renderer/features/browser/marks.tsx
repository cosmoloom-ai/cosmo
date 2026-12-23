import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserKey, Fit, Mark } from '../../../shared/browser'
import { Button, IconButton } from '../../kit/button'
import { TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { attempt } from '../../kit/toasts'
import { MAC } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './browser.module.css'

/** What an element is called for people: the component it is of, else what it says, else its tag. */
const nameOf = ({ element: { components, text, tag } }: Mark): string => components.at(-1) ?? (text || /^<(\w+)/.exec(tag)?.[1] || tag)
const GAP = 8

/** What should change about the element that was just picked, written beside it. */
export function NoteBox({ at, fitted: { view, scale }, mark, onSend }: { at: BrowserKey; fitted: Fit; mark: Mark; onSend: () => void }) {
  const [note, setNote] = useState(mark.note)
  const anchor = useRef<HTMLSpanElement>(null)
  const box = useRef<HTMLFormElement>(null)
  /** How it ended; a press beside it keeps what was written. */
  const ended = useRef(false)
  const latest = useRef(note)
  useEffect(() => void (latest.current = note), [note])

  const end = async (then?: () => unknown): Promise<void> => {
    ended.current = true
    box.current?.hidePopover()
    await attempt(() => api.browser.note(at, mark.id, latest.current))
    await then?.()
  }
  useLayoutEffect(() => {
    const [form, element] = [box.current!, anchor.current!]
    form.showPopover()
    form.querySelector('textarea')?.focus()
    const stage = element.offsetParent!.getBoundingClientRect()
    const around = element.getBoundingClientRect()
    const { width, height } = form.getBoundingClientRect()
    const top = Math.max(stage.top, around.top)
    const bottom = Math.min(stage.bottom, around.bottom)
    const below = bottom + GAP + height <= innerHeight - GAP
    form.style.left = `${Math.max(GAP, Math.min(Math.max(stage.left, around.left), innerWidth - width - GAP))}px`
    form.style.top = `${below ? bottom + GAP : Math.max(GAP, top - height - GAP)}px`
  }, [])

  const { rect, source } = mark.element
  return (
    <>
      <span ref={anchor} className={styles.mark} style={{ left: view.x + rect.x * scale, top: view.y + rect.y * scale, width: rect.width * scale, height: rect.height * scale }} />
      <form
        ref={box} popover="auto" className={styles.note} aria-label={t('browser.note_placeholder')} onToggle={(event) => event.newState === 'closed' && !ended.current && void end()}
        onSubmit={(event) => {
          event.preventDefault()
          void end(onSend)
        }}
      >
        <span className={styles.what}><Icon name="mouse-pointer-click" size={13} /><b className="cut">{nameOf(mark)}</b>{source && <small className="cut" data-tip={source.file} data-tip-when="cut">{source.file.slice(source.file.lastIndexOf('/') + 1)}{source.line !== null && `:${source.line}`}</small>}</span>
        <TextArea
          value={note} onChange={setNote} rows={2} placeholder={t('browser.note_placeholder')} aria-label={t('browser.note_placeholder')}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !note.trim()) return
            event.preventDefault()
            void end(() => api.browser.point(at, true))
          }}
          onEnter={() => note.trim() && void end(onSend)}
          onEscape={() => {
            latest.current = mark.note
            void end()
          }}
        />
        <span className={styles.answers}>
          <Button small disabled={!note.trim()} tip={MAC ? '⌘↩' : 'Ctrl Enter'} onClick={() => void end(() => api.browser.point(at, true))}>{t('browser.note_more')}</Button>
          <Button small kind="primary" type="submit" disabled={!note.trim()}>{t('browser.note_send')}</Button>
        </span>
      </form>
    </>
  )
}

/** Notes that wait to go to the agent together. */
export function MarksBar({ at, marks, onSend }: { at: BrowserKey; marks: readonly Mark[]; onSend: () => void }) {
  const show = (id: string | null): void => void api.browser.showMark(at, id).catch(() => {})
  return (
    <section ref={useLeave<HTMLElement>()} className={styles.marks} aria-label={t('browser.marks', { n: marks.length })}>
      <ol>
        {marks.map((mark, i) => (
          <li key={mark.id} onPointerEnter={() => show(mark.id)} onPointerLeave={() => show(null)}>
            <i>{i + 1}</i>
            <button type="button" aria-label={`${t('browser.note_edit')}: ${mark.note}`} onClick={() => void attempt(() => api.browser.rewrite(at, mark.id))}><span className="cut">{mark.note}</span><small className="cut">{nameOf(mark)}</small></button>
            <IconButton icon="x" size={22} iconSize={11} tip={t('browser.note_remove')} onClick={() => void attempt(() => api.browser.dropMark(at, mark.id))} />
          </li>
        ))}
      </ol>
      <Button small kind="primary" icon="message-square-plus" onClick={onSend}>{t('browser.marks_send', { n: marks.length })}</Button>
    </section>
  )
}
