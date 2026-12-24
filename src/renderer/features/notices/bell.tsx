import { type KeyboardEvent, useEffect, useRef } from 'react'
import type { Notice } from '../../../shared/notices'
import type { Work } from '../../../shared/work'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { leave } from '../../kit/leave'
import { MenuItem, useContextMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { useKeys } from '../../lib/commands'
import { ago, t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { closeNotices, openOverlay, useNav } from '../../lib/nav'
import { answerByKey, AskAnswers, AskText } from '../work/asks'
import { useMinutes, useWork } from '../work/work'
import { openNotice, sentenceOf, waitingFor } from './notices'
import styles from './notices.module.css'

const PANEL = 'notices'

/** The bell at the foot of the sidebar, with how many notifications nobody has looked at. */
export function Bell() {
  const unread = useLive(live.notices.unread, 'all') ?? 0
  const keys = useKeys('notifications.toggle')
  const name = unread ? `${t('notices.title')}, ${t('notices.unread', { n: unread })}` : t('notices.title')
  return (
    <button type="button" className={styles.bell} popoverTarget={PANEL} data-testid="bell" data-tip={keys ? `${name} · ${keys}` : name} aria-label={name}>
      <Icon name="bell" size={14} />{unread > 0 && <b>{unread > 99 ? '99+' : unread}</b>}
    </button>
  )
}

/** What Cosmo told, or would have told: over the foot of the sidebar, also while that is hidden. */
export function NoticePanel() {
  const open = useNav((nav) => nav.notices)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const { current } = panel
    if (current && current.matches(':popover-open') !== open) current.togglePopover(open)
    if (open) current?.focus()
  }, [open])
  return (
    <div ref={panel} id={PANEL} popover="auto" role="dialog" aria-label={t('notices.title')} tabIndex={-1} className={styles.panel} onKeyDown={moveFocus} onBeforeToggle={(event) => { if (event.target === event.currentTarget && event.newState === 'closed') leave(event.currentTarget) }} onToggle={(event) => { if (event.target === event.currentTarget) useNav.setState({ notices: event.newState === 'open' }) }}>
      {open && <Content />}
    </div>
  )
}

function Content() {
  const notices = useLive(live.notices.history, 'all')
  const work = useWork()
  useMinutes()
  const [menu, openMenu] = useContextMenu((notice: Notice) => (
    <MenuItem icon={notice.unread ? 'check' : 'bell-dot'} onClick={() => attempt(() => api.notices.mark(notice.id, !notice.unread))}>{t(notice.unread ? 'notices.mark_read' : 'notices.mark_unread')}</MenuItem>
  ))
  const settings = (): void => {
    closeNotices()
    openOverlay('settings', { section: 'notifications' })
  }
  if (!notices) return null
  return (
    <>
      <header>
        <h2>{t('notices.title')}</h2>
        {notices.some(({ unread }) => unread) && <Button small kind="ghost" onClick={() => attempt(() => api.notices.markAllRead())}>{t('notices.all_read')}</Button>}
        {notices.length > 0 && <Button small kind="ghost" onClick={() => attempt(() => api.notices.clear())}>{t('notices.clear')}</Button>}
        <IconButton icon="settings" tip={t('notices.settings')} onClick={settings} />
      </header>
      {notices.length === 0
        ? <Empty icon="bell" title={t('notices.empty')} hint={t('notices.empty_hint')} />
        : <ul>{notices.map((notice) => <Row key={notice.id} notice={notice} work={waitingFor(notice, work)} onContextMenu={(event) => openMenu(event, notice)} />)}</ul>}
      {menu}
    </>
  )
}

function Row({ notice, work, onContextMenu }: { notice: Notice; work?: Work; onContextMenu: (event: React.MouseEvent) => void }) {
  // Only the newest one of a session speaks for what it asks now.
  const ask = notice.unread ? work?.asks[0] : undefined
  const said = sentenceOf(notice)
  const key = (event: KeyboardEvent): void => {
    if (work && ask) answerByKey(event, work, ask)
    if (event.key !== 'Enter' || event.target !== event.currentTarget) return
    event.preventDefault()
    void openNotice(notice)
  }
  return (
    <li tabIndex={0} className={styles.row} data-unread={notice.unread || undefined} data-kind={notice.kind} onClick={() => void openNotice(notice)} onKeyDown={key} onContextMenu={onContextMenu}>
      <span className={styles.lead}>{notice.agent ? <AgentGlyph agent={notice.agent} size={18} /> : <Icon name={notice.kind === 'failed' ? 'circle-x' : notice.kind === 'needs_you' ? 'circle-question-mark' : 'info'} size={16} />}</span>
      <div>
        <p className={styles.title}><b className="cut">{notice.title}</b><small>{ago(notice.at)}</small></p>
        {work && ask
          ? <div className={styles.asked} onClick={(event) => event.stopPropagation()}><AskText work={work} ask={ask} /><div className={styles.answers}><AskAnswers work={work} ask={ask} small keys /></div></div>
          : (said || notice.text) && <p className={styles.text}>{said && <span>{said}</span>}{said && notice.text && ' · '}{notice.text}</p>}
      </div>
    </li>
  )
}

/** Arrow keys go from row to row, the first one into them. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' || (event.target as Element).closest('input, [role="menu"]')) return
  const rows = [...event.currentTarget.querySelectorAll('li')]
  const at = rows.findIndex((row) => row.contains(document.activeElement))
  event.preventDefault()
  rows[Math.min(rows.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
}
