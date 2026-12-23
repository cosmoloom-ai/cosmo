import { memo, useLayoutEffect, useRef, useState } from 'react'
import { shownAddress } from '../../../core/browser/address'
import type { BrowserKey, LogEntry } from '../../../shared/browser'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Icon, type IconName } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { attempt } from '../../kit/toasts'
import { t, useLocale } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './browser.module.css'

const ICONS: Record<LogEntry['level'], IconName> = { error: 'circle-x', request: 'cloud', warning: 'circle-alert', info: 'info' }

/** What the page wrote to its console, and its requests that failed. */
export function Console({ at, onSend, onClose }: { at: BrowserKey; onSend: (entries: readonly LogEntry[]) => void; onClose: () => void }) {
  const log = useLive(live.browser.log, at) ?? NONE
  const [all, setAll] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const errors = log.filter(({ level }) => level === 'error' || level === 'request')
  const shown = all ? log : log.filter(({ level }) => level !== 'info')
  // The newest is in view, as long as nobody reads further up.
  const isAtEnd = useRef(true)
  useLayoutEffect(() => {
    if (isAtEnd.current) list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [shown.length])
  return (
    <section ref={useLeave<HTMLElement>()} className={styles.console} aria-label={t('browser.console')}>
      <header>
        <b>{t('browser.console')}</b>
        <Segments label={t('browser.level_filter')} value={all ? 'all' : 'errors'} onChange={(value) => setAll(value === 'all')} items={[{ value: 'errors', label: t('browser.only_errors') }, { value: 'all', label: t('browser.everything') }]} />
        <span className="grow" />
        {errors.length > 0 && <Button small icon="message-square-plus" onClick={() => onSend(errors)}><span className="cut">{t('browser.console_send')}</span></Button>}
        <IconButton icon="eraser" size={24} tip={t('browser.console_clear')} disabled={log.length === 0} onClick={() => void attempt(() => api.browser.clearLog(at))} />
        <IconButton icon="x" size={24} tip={t('common.close')} onClick={onClose} />
      </header>
      {shown.length === 0 ? <p className={styles.none}><b>{t('browser.console_none')}</b> {t('browser.console_none_hint')}</p> : (
        <div ref={list} className={styles.lines} role="log" onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => void (isAtEnd.current = scrollTop + clientHeight > scrollHeight - 20)}>
          {shown.map((entry) => <Line key={entry.id} entry={entry} />)}
        </div>
      )}
    </section>
  )
}
const NONE: LogEntry[] = []

const Line = memo(function Line({ entry: { level, text, source, count } }: { entry: LogEntry }) {
  useLocale()
  return (
    <div className={styles.line} data-level={level}>
      <Icon name={ICONS[level]} size={13} />
      <span className="selectable"><i className={styles.said}>{t(`browser.level_${level}`)} </i>{text}{level === 'request' && ` ${shownAddress(source)}`}</span>
      {count > 1 && <b>{count}</b>}
      {level !== 'request' && source && <small className="cut" data-tip={source} data-tip-when="cut">{source.slice(source.lastIndexOf('/') + 1).replace(/^:/, '/:')}</small>}
    </div>
  )
})
