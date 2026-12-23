import type { ReactNode } from 'react'
import { addressOf, isForBrowsers } from '../../../shared/ports'
import { IconButton } from '../../kit/button'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { onRowEnter } from '../programs/programs'
import styles from './ports.module.css'

const shown = (port: number): string => (isForBrowsers(port) ? addressOf(port) : `localhost:${port}`)
export const openPort = (port: number): void => void attempt(() => api.app.openLink(addressOf(port)))
export const copyPort = (port: number): void => void navigator.clipboard.writeText(shown(port)).then(() => toast({ title: t('ports.copied', { address: shown(port) }), tone: 'ok' }))

interface PortLineProps {
  port: number
  /** Something answers there: it can be opened and copied. */
  answers?: boolean
  what: ReactNode
  /** Under it: who started it, how it stands. */
  detail?: ReactNode
  /** At its end, always in sight. */
  mark?: ReactNode
  busy?: boolean
  /** More that can be done with it, after Open and Copy. */
  children?: ReactNode
}

/** A port of this computer in a list. */
export function PortLine({ port, answers = true, what, detail, mark, busy, children }: PortLineProps) {
  const opens = answers && isForBrowsers(port)
  return (
    <li className={styles.row} data-row data-testid={`port-${port}`} data-busy={busy || undefined} tabIndex={-1} onKeyDown={onRowEnter(() => opens && openPort(port))}>
      {opens ? <button type="button" className={styles.port} aria-label={`${t('ports.open')}: ${port}`} data-tip={t('ports.open')} onClick={() => openPort(port)}>{port}</button> : <span className={styles.port} data-off={answers ? undefined : ''}>{port}</span>}
      <div className={styles.what}>{what}{detail && <small>{detail}</small>}</div>
      {mark}
      <span className={styles.actions}>
        {opens && <IconButton icon="external-link" tip={t('ports.open')} onClick={() => openPort(port)} />}
        {answers && <IconButton icon="copy" tip={t('ports.copy')} onClick={() => copyPort(port)} />}
        {children}
      </span>
    </li>
  )
}
