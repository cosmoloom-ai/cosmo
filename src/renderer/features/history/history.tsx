import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { folded, wordsOf } from '../../../core/util/folded'
import type { FoundSessions, OldSession } from '../../../shared/history'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Fold } from '../../kit/fold'
import { Marked } from '../../kit/marked'
import { Menu, MenuItem, Select } from '../../kit/menu'
import { AgentGlyph, Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { agentName } from '../../lib/agent_names'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { findFirst } from '../chat/find_first'
import { lookFor, useLook } from './look'
import styles from './history.module.css'

const [HERE, ALL] = ['here', '']
/** Rows drawn at most; words narrow the rest down. */
const MOST = 200

/** Letters that are looked for in all that was said: fewer are in every conversation. */
const SHORTEST = 2
/** After the last letter; and until it is asked again while conversations are still being read. */
const TYPED_MS = 80
const READING_MS = 700

const has = (words: readonly string[], ...texts: (string | null)[]): boolean => {
  const all = folded(texts.join('\n'))
  return words.every((word) => all.includes(word))
}

/** The conversations with agents on this computer, to find an old one and go on with it: by what they are about, and by all that was said in them. */
export default function History({ head, root }: { head: ReactNode; root: string }) {
  const [sessions, setSessions] = useState<OldSession[]>()
  const query = useLook((look) => look.query)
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

  const folder = where === HERE ? root : null
  const inside = useInside(query.trim(), folder)
  const words = useMemo(() => wordsOf(query), [query])
  const agents = useMemo(() => [...new Set((sessions ?? []).map((one) => one.agent))], [sessions])
  const found = useMemo(() => {
    const inPlace = (sessions ?? []).filter((one) => folder === null || one.root === folder)
    if (words.length === 0) return inPlace
    const all = new Map([...inPlace.filter(({ title, folder, branch, model, first, last, id }) => has(words, title, folder, branch, model, first, last, id)), ...(inside?.sessions ?? [])].map((one) => [one.path, one]))
    // What it is called says more than a word somewhere in it.
    return [...all.values()].sort((a, b) => Number(has(words, b.title)) - Number(has(words, a.title)) || b.updated - a.updated)
  }, [sessions, folder, words, inside])
  const shown = found.filter((one) => agent === ALL || one.agent === agent)
  const move = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const rows = [...list.current!.querySelectorAll<HTMLElement>('[data-row]')]
    const at = rows.indexOf((event.target as Element).closest<HTMLElement>('[data-row]')!)
    if (at < 0 && !(event.target as Element).matches('input')) return
    event.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, at + step))]?.focus()
  }
  const left = inside?.left ?? 0
  const hint = left > 0 ? <Busy>{t(left === 1 ? 'history.reading_one' : 'history.reading', { n: left })}</Busy>
    : words.length === 0 ? t('history.hint') : shown.length > 0 && t(shown.length === 1 ? 'history.hits_one' : 'history.hits', { n: shown.length })

  return (
    <>
      <PageHead controls={<>
        <Select bare name={t('history.where')} value={where} options={[{ value: HERE, label: t('history.scope_workspace') }, { value: ALL, label: t('history.scope_all') }]} onChange={setWhere} />
        {agents.length > 1 && <Select bare name={t('history.agent')} value={agent} onChange={setAgent} options={[{ value: ALL, label: t('history.all_agents') }, ...agents.map((id) => ({ value: id as string, label: agentName(id), lead: <AgentGlyph agent={id} size={15} /> }))]} />}
      </>}>{head}</PageHead>
      <div className={styles.scroll}>
        <div ref={list} className={styles.page} onKeyDown={move}>
          <Field autoFocus icon="search" value={query} onChange={lookFor} onEscape={query ? () => lookFor('') : undefined} aria-label={t('history.filter')} placeholder={t('history.filter')} />
          <p className={styles.hint} role="status">{hint}</p>
          {!sessions ? <Busy>{t('history.loading')}</Busy>
            : shown.length > 0 ? shown.slice(0, MOST).map((one) => <Row key={one.path} root={root} session={one} query={query} words={words} open={picked === one.path} onOpen={() => setPicked(picked === one.path ? null : one.path)} />)
            : (words.length === 0 || (inside !== null && left === 0)) && <Nothing words={words.length > 0} onAll={where === HERE && sessions.length > 0 ? () => setWhere(ALL) : undefined} />}
          {shown.length > MOST && <p className={styles.hint}>{t('history.more', { n: shown.length - MOST })}</p>}
        </div>
      </div>
    </>
  )
}

/** What was found in all that was said, as somebody types; null: not known yet for this query. While conversations are still being read, it is asked again. */
function useInside(query: string, folder: string | null): FoundSessions | null {
  const [found, setFound] = useState<{ query: string; folder: string | null; answer: FoundSessions } | null>(null)
  const isLong = query.length >= SHORTEST
  useEffect(() => {
    if (!isLong) return setFound(null)
    let timer: number | undefined
    let current = true
    const ask = async (): Promise<void> => {
      const answer = await attempt(() => api.history.search(query, folder))
      if (!current || !answer) return
      setFound({ query, folder, answer })
      if (answer.left > 0) timer = window.setTimeout(() => void ask(), READING_MS)
    }
    timer = window.setTimeout(() => void ask(), TYPED_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [query, folder, isLong])
  if (!isLong) return { sessions: [], left: 0 }
  return found?.query === query && found.folder === folder ? found.answer : null
}

const Nothing = ({ words, onAll }: { words: boolean; onAll?: () => void }) => (
  <div className={styles.none}>
    <Empty icon="message-square" title={t(words ? 'history.no_hits' : 'history.none')} hint={words ? undefined : t(onAll ? 'history.none_here' : 'history.none_hint')}>
      {onAll && <Button small onClick={onAll}>{t('history.look_everywhere')}</Button>}
    </Empty>
  </div>
)

interface RowProps {
  root: string
  session: OldSession
  query: string
  words: readonly string[]
  open: boolean
  onOpen: () => void
}

function Row({ root, session, query, words, open, onOpen }: RowProps) {
  const { path, agent, title, folder, branch, model, first, last, updated, subagents, command, id, gone, found } = session
  const about = [folder.split(/[\\/]/).at(-1), branch, model, subagents > 0 && t(subagents === 1 ? 'history.subagents_one' : 'history.subagents', { n: subagents })].filter(Boolean).join(' · ')
  const resume = (): Promise<void | undefined> => attempt(async () => {
    const at = session.open ?? await api.history.resume(root, path)
    // Its chat opens where that was said. It looks for one text, and the words can lie apart.
    if (found) findFirst(at, folded(found.text).includes(folded(query.trim())) ? query.trim() : words.toSorted((a, b) => b.length - a.length)[0]!)
    goTo({ place: 'task', run: at.id }, at.root)
  })
  const copy = (text: string) => () => void navigator.clipboard.writeText(text).then(() => toast({ title: t('chat.copied'), tone: 'ok' }))
  return (
    <section className={styles.session} data-open={open || undefined}>
      <button type="button" data-row className={styles.row} aria-expanded={open} onClick={onOpen}>
        <AgentGlyph agent={agent} size={18} />
        <span className={styles.text}>
          <b className="cut"><Marked text={title} words={words} /></b>
          <small className="cut">{found ? <>{found.user && `${t('activity.you')}: `}<Marked text={found.text} words={words} />{found.count > 1 && ` · ${t('history.times', { n: found.count })}`}</> : about}</small>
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
          {command !== null && <Button small icon="copy" onClick={copy(command)}>{t('history.copy_command')}</Button>}
          {gone && <span>{t('history.folder_gone')}</span>}
          <span className="grow" />
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
            <MenuItem icon="copy" onClick={copy(first || title)}>{t('history.copy_prompt')}</MenuItem>
            <MenuItem icon="copy" onClick={copy(id)}>{t('history.copy_id')}</MenuItem>
            {command !== null && <MenuItem icon="folder-open" onClick={() => void attempt(() => api.history.showFile(path))}>{t('history.show_log')}</MenuItem>}
          </Menu>
        </footer>
      </Fold>
    </section>
  )
}
