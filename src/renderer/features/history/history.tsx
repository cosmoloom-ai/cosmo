import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { specOf } from '../../../core/providers/catalog'
import type { OldSession } from '../../../shared/history'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Fold } from '../../kit/fold'
import { Menu, MenuItem, Select } from '../../kit/menu'
import { AgentGlyph, Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import styles from './history.module.css'

const [HERE, ALL] = ['here', '']
/** Rows drawn at most; words narrow the rest down. */
const MOST = 200

const fits = (words: readonly string[], { title, folder, branch, model, first, last, id }: OldSession): boolean => {
  const all = [title, folder, branch, model, first, last, id].join('\n').toLocaleLowerCase()
  return words.every((word) => all.includes(word))
}

/** The conversations the agents keep on this computer, to find an old one and go on with it. Typing filters them; Enter looks inside. */
export default function History({ head, root }: { head: ReactNode; root: string }) {
  const [sessions, setSessions] = useState<OldSession[]>()
  /** What a search inside them found, until something else is typed. */
  const [hits, setHits] = useState<OldSession[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [where, setWhere] = useState(HERE)
  const [agent, setAgent] = useState(ALL)
  const [picked, setPicked] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const read = useCallback(() => void attempt(() => api.history.list()).then((found) => found && setSessions(found)), [])
  useEffect(() => {
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [read])

  const agents = useMemo(() => [...new Set((sessions ?? []).map((one) => one.agent))], [sessions])
  const inPlace = (sessions ?? []).filter((one) => where === ALL || one.root === root)
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const found = (hits ?? inPlace.filter((one) => fits(words, one))).filter((one) => agent === ALL || one.agent === agent)
  const write = (next: string): void => {
    setQuery(next)
    setHits(null)
    setSearching(false)
  }
  const lookInside = async (folder = where === HERE ? root : null): Promise<void> => {
    if (!query.trim()) return
    setSearching(true)
    const next = await attempt(() => api.history.search(query, folder))
    // A later search took its place.
    if (next === null) return
    setSearching(false)
    if (next) setHits(next)
  }
  const move = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const rows = [...list.current!.querySelectorAll<HTMLElement>('[data-row]')]
    const at = rows.indexOf((event.target as Element).closest<HTMLElement>('[data-row]')!)
    if (at < 0 && !(event.target as Element).matches('input')) return
    event.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, at + step))]?.focus()
  }
  const hint = searching ? null : hits ? t(hits.length === 1 ? 'history.hits_one' : 'history.hits', { n: hits.length }) : words.length ? t('history.press_enter') : t('history.hint')

  return (
    <>
      <PageHead controls={<>
        <Select bare name={t('history.where')} value={where} options={[{ value: HERE, label: t('history.scope_workspace') }, { value: ALL, label: t('history.scope_all') }]} onChange={(next) => {
          setWhere(next)
          if (hits) void lookInside(next === HERE ? root : null)
        }} />
        {agents.length > 1 && <Select bare name={t('history.agent')} value={agent} onChange={setAgent} options={[{ value: ALL, label: t('history.all_agents') }, ...agents.map((id) => ({ value: id as string, label: specOf(id).name, lead: <AgentGlyph agent={id} size={15} /> }))]} />}
      </>}>{head}</PageHead>
      <div className={styles.scroll}>
        <div ref={list} className={styles.page} onKeyDown={move}>
          <Field autoFocus icon="search" value={query} onChange={write} onEnter={() => void lookInside()} onEscape={query ? () => write('') : undefined} aria-label={t('history.filter')} placeholder={t('history.filter')} />
          <p className={styles.hint} role="status">{searching ? <Busy>{t('history.searching')}</Busy> : hint}</p>
          {!sessions ? <Busy>{t('history.loading')}</Busy>
            : found.length > 0 ? found.slice(0, MOST).map((one) => <Row key={one.path} root={root} session={one} open={picked === one.path} onOpen={() => setPicked(picked === one.path ? null : one.path)} />)
            : !searching && <Nothing words={words.length > 0} inside={hits !== null} onAll={where === HERE && sessions.length > 0 ? () => { setWhere(ALL); if (hits) void lookInside(null) } : undefined} />}
          {found.length > MOST && <p className={styles.hint}>{t('history.more', { n: found.length - MOST })}</p>}
        </div>
      </div>
    </>
  )
}

const Nothing = ({ words, inside, onAll }: { words: boolean; inside: boolean; onAll?: () => void }) => (
  <div className={styles.none}>
    <Empty icon="message-square" title={t(inside ? 'history.no_hits' : words ? 'history.no_match' : 'history.none')} hint={words ? undefined : t(onAll ? 'history.none_here' : 'history.none_hint')}>
      {onAll && <Button small onClick={onAll}>{t('history.look_everywhere')}</Button>}
    </Empty>
  </div>
)

function Row({ root, session, open, onOpen }: { root: string; session: OldSession; open: boolean; onOpen: () => void }) {
  const { path, agent, title, folder, branch, model, first, last, updated, subagents, command, id, gone, found } = session
  const about = [folder.split(/[\\/]/).at(-1), branch, model, subagents > 0 && t(subagents === 1 ? 'history.subagents_one' : 'history.subagents', { n: subagents })].filter(Boolean).join(' · ')
  const resume = (): Promise<void | undefined> => attempt(async () => {
    const at = session.open ?? await api.history.resume(root, path)
    goTo({ place: 'task', run: at.id }, at.root)
  })
  const copy = (text: string) => () => void navigator.clipboard.writeText(text).then(() => toast({ title: t('chat.copied'), tone: 'ok' }))
  return (
    <section className={styles.session} data-open={open || undefined}>
      <button type="button" data-row className={styles.row} aria-expanded={open} onClick={onOpen}>
        <AgentGlyph agent={agent} size={18} />
        <span className={styles.text}>
          <b className="cut">{title}</b>
          <small className="cut">{found ? <>{found.user && `${t('activity.you')}: `}{found.text}{found.count > 1 && ` · ${t('history.times', { n: found.count })}`}</> : about}</small>
        </span>
        <time>{ago(updated)}</time>
      </button>
      <Fold open={open} className={styles.more}>
        <dl>
          {first && first !== title && <div><dt>{t('history.first_prompt')}</dt><dd>{first}</dd></div>}
          {last && <div><dt>{t('history.last_prompt')}</dt><dd>{last}</dd></div>}
          <div><dt>{t('history.folder')}</dt><dd>{[folder, branch, model].filter(Boolean).join(' · ')}</dd></div>
        </dl>
        <footer>
          <Button small kind="primary" disabled={gone && !session.open} onClick={resume}>{t(session.open ? 'inbox.open_session' : 'history.resume')}</Button>
          <Button small icon="copy" onClick={copy(command)}>{t('history.copy_command')}</Button>
          {gone && <span>{t('history.folder_gone')}</span>}
          <span className="grow" />
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
            <MenuItem icon="copy" onClick={copy(first || title)}>{t('history.copy_prompt')}</MenuItem>
            <MenuItem icon="copy" onClick={copy(id)}>{t('history.copy_id')}</MenuItem>
            <MenuItem icon="folder-open" onClick={() => void attempt(() => api.history.showFile(path))}>{t('history.show_log')}</MenuItem>
          </Menu>
        </footer>
      </Fold>
    </section>
  )
}
