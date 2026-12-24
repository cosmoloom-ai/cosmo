import { useEffect, useRef, useState } from 'react'
import { shownAddress, siteOf } from '../../../core/browser/address'
import type { BrowserKey, Failure } from '../../../shared/browser'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import styles from './browser.module.css'

/** Browsers that had a page since Cosmo runs: closing the last one is no wish for the next. */
const had = new Set<string>()
export const noteHad = ({ root, cwd }: BrowserKey): void => void had.add(`${root} ${cwd}`)
/** The server the user started from here, by browser: its page opens when it answers. */
const started = new Map<string, { command: string; terminal: string }>()

/** No page yet: what this task serves, and how to start it. */
export function Start({ at }: { at: BrowserKey }) {
  const starts = useLive(live.browser.starts, at)
  const id = `${at.root} ${at.cwd}`
  const [waits, setWaits] = useState(started.get(id) ?? null)
  const first = starts?.servers.find(({ page }) => page)?.url
  const open = (url: string): void => void attempt(async () => {
    await api.browser.open(at, url)
    await api.browser.focus(at)
  })
  useEffect(() => {
    if (!first || (had.has(id) && !started.has(id))) return
    started.delete(id)
    void attempt(() => api.browser.open(at, first))
  }, [first, id, at])
  if (!starts) return <div className={styles.empty} />
  const { servers, commands, file } = starts
  const run = async (command: string): Promise<void> => {
    const terminal = await attempt(() => api.browser.start(at, command))
    if (!terminal) return
    started.set(id, { command, terminal })
    setWaits({ command, terminal })
  }
  if (waits && servers.length === 0) {
    return (
      <div className={styles.empty}>
        <Empty icon="square-terminal" title={t('browser.starting', { command: waits.command })} hint={t('browser.starting_hint')}>
          <Busy>{null}</Busy>
          <Button onClick={() => goTo({ place: 'terminals', shell: waits.terminal }, at.root)}>{t('browser.show_terminal')}</Button>
        </Empty>
      </div>
    )
  }
  return (
    <div className={styles.empty}>
      <Empty icon="globe" title={t('browser.start_title')} hint={servers.length > 0 ? undefined : t(commands.length > 0 ? 'browser.start_hint' : 'browser.start_hint_none')}>
        {servers.length > 0 && (
          <div className={styles.servers}>
            <small>{t('browser.served')}</small>
            {servers.map(({ url, title, process, page }) => (
              <button key={url} type="button" onClick={() => open(url)}>
                <Icon name="globe" size={14} /><b>{shownAddress(url)}</b><span className="cut dim">{title || (page ? process : `${process} · ${t('browser.no_page')}`)}</span><Icon name="arrow-right" size={13} />
              </button>
            ))}
          </div>
        )}
        {servers.length === 0 && commands[0] && <Button kind="primary" icon="play" onClick={() => void run(commands[0]!)}>{t('browser.run', { command: commands[0] })}</Button>}
        {servers.length === 0 && commands.length > 1 && <span className={styles.others}>{commands.slice(1).map((command) => <Button key={command} kind="ghost" small onClick={() => void run(command)}>{command}</Button>)}</span>}
        {file && servers.length === 0 && <Button kind={commands.length > 0 ? 'ghost' : 'secondary'} icon="file" onClick={() => open(`file://${file.split('/').map(encodeURIComponent).join('/')}`)}>{t('browser.open_file', { name: file.slice(at.cwd.length + 1) })}</Button>}
      </Empty>
    </div>
  )
}

/** A page that did not come, and what helps. */
export function Failed({ at, failure: { kind, url, code } }: { at: BrowserKey; failure: Failure }) {
  const site = shownAddress(siteOf(url)) || shownAddress(url)
  const retry = (): void => void attempt(() => api.browser.go(at, 'reload'))
  const isServer = kind === 'refused' && /^https?:\/\/(localhost|127\.|\[::1\]|[^/]*\.localhost)/.test(url)
  const [title, hint] = [t(`browser.${kind}`, { site }), kind === 'other' ? `${site} · ${code}` : t(`browser.${kind}_hint`, { code })]
  return (
    <div className={styles.empty}>
      <Empty icon={kind === 'offline' ? 'cloud' : kind === 'certificate' ? 'shield' : 'circle-alert'} title={title} hint={kind === 'refused' && !isServer ? code : hint}>
        <span className={styles.answers}>
          {kind === 'certificate' && <Button kind="ghost" onClick={() => void attempt(() => api.browser.acceptCertificate(at))}>{t('browser.certificate_open')}</Button>}
          {kind !== 'blocked' && <Button onClick={retry}>{t('browser.retry')}</Button>}
        </span>
      </Empty>
      {isServer && <WhenItServes at={at} url={url} then={retry} />}
    </div>
  )
}

/** Looks whether something listens on the port again, and calls `then` once. */
function WhenItServes({ at, url, then }: { at: BrowserKey; url: string; then: () => void }) {
  const servers = useLive(live.browser.starts, at)?.servers
  // The first look can still be from before the server went.
  const first = useRef(servers)
  const there = servers !== first.current && servers?.some((server) => String(server.port) === new URL(url).port)
  const go = useRef(then)
  useEffect(() => {
    if (there) go.current()
  }, [there])
  return null
}
