import { type KeyboardEvent, useDeferredValue, useEffect, useRef, useState } from 'react'
import type { InboxShow, Letter } from '../../../shared/inbox'
import type { OverlayProps } from '../../app/overlays'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { confirm } from '../../kit/confirm'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { Icon } from '../../kit/icon'
import { ago, t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { useMinutes } from '../work/work'
import { useWorkspaceName, useWorkspaces } from '../workspaces/workspaces'
import styles from './inbox.module.css'
import { LetterView } from './letter_view'

const keyOf = ({ root, id }: Letter): string => `${root} ${id}`

/** Everything agents asked or reported, by workspace: the list, and the one that is picked in full beside it. */
export default function Inbox({ onClose }: OverlayProps<'inbox'>) {
  const [show, setShow] = useState<InboxShow>('open')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const query = useDeferredValue(search)
  const found = useLive(live.inbox.list, { show, search: query })
  // The list stays while a new one is on its way.
  const [inbox, setInbox] = useState(found)
  if (found && found !== inbox) setInbox(found)
  useMinutes()

  const letters = inbox?.groups.flatMap((group) => group.letters) ?? []
  const at = letters.findIndex((letter) => keyOf(letter) === picked)
  /** Where the picked one was: when it is dealt with, the next one takes its place. */
  const last = useRef(0)
  useEffect(() => {
    if (at >= 0) last.current = at
  }, [at])
  const letter = letters[at] ?? letters[Math.min(last.current, letters.length - 1)]

  const move = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step || !letter || (event.target as Element).closest('article')) return
    event.preventDefault()
    const next = letters[Math.min(letters.length - 1, Math.max(0, letters.indexOf(letter) + step))]!
    setPicked(keyOf(next))
    document.getElementById(`letter ${keyOf(next)}`)?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <Dialog name={t('inbox.title')} width={920} className={styles.inbox} onClose={onClose}>
      <div className={styles.frame} onKeyDown={move}>
        <header>
          <h2>{t('inbox.title')}</h2>
          <Segments label={t('inbox.show')} value={show} onChange={setShow} items={[
            { value: 'open', label: inbox?.waiting ? `${t('inbox.needs_you')} ${inbox.waiting}` : t('inbox.needs_you') }, { value: 'all', label: t('inbox.all') }, { value: 'archived', label: t('inbox.archived') }
          ]} />
          <span className="grow" />
          <Field small icon="search" className={styles.search} value={search} onChange={setSearch} onEscape={search ? () => setSearch('') : undefined} placeholder={t('inbox.search')} aria-label={t('inbox.search')} />
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </header>
        {inbox && (letter
          ? <div className={styles.panes}>
              <div className={styles.list}>
                {inbox.groups.map((group) => <Group key={group.root} root={group.root} letters={group.letters} alone={inbox.groups.length === 1} picked={letter} onPick={(one) => setPicked(keyOf(one))} />)}
                {inbox.more > 0 && <p className={styles.more}>{t('inbox.more', { n: inbox.more })}</p>}
                {show === 'all' && letters.some(({ waits }) => !waits) && <Button small kind="ghost" icon="archive" onClick={() => attempt(() => api.inbox.archiveRead())}>{t('inbox.archive_read')}</Button>}
                {show !== 'open' && !query && letters.some(({ waits, kind }) => !waits && kind !== 'decision') && <Button small kind="ghost" icon="trash" onClick={() => void askDeleteAll(show === 'archived')}>{t('inbox.delete_all')}</Button>}
              </div>
              <LetterView key={keyOf(letter)} letter={letter} onClose={onClose} />
            </div>
          : <Empty icon={query ? 'search' : 'inbox'} title={t(query ? 'inbox.not_found' : show === 'archived' ? 'inbox.none_archived' : 'inbox.empty')} hint={query ? undefined : t(show === 'open' ? 'inbox.empty_hint_open' : 'inbox.empty_hint')} />)}
      </div>
    </Dialog>
  )
}

/** Deletes what is archived, or what is dealt with: first it is counted, and only what was counted goes. */
const askDeleteAll = (archived: boolean): Promise<void | undefined> => attempt(async () => {
  const doomed = await api.inbox.deletable(archived)
  const n = Object.values(doomed).flat().length
  if (n) confirm({ title: n === 1 ? t('inbox.delete_ask_one') : t('inbox.delete_ask', { n }), text: t(archived ? 'inbox.delete_archived_text' : 'inbox.delete_done_text'), action: t('common.delete'), danger: true, run: async () => void (await api.inbox.removeAll(doomed)) })
})

function Group({ root, letters, alone, picked, onPick }: { root: string; letters: readonly Letter[]; alone: boolean; picked: Letter; onPick: (letter: Letter) => void }) {
  const workspace = useWorkspaces()?.open.find((one) => one.root === root)
  const name = useWorkspaceName(workspace ?? { root, name: root })
  return (
    <section aria-label={name}>
      {!alone && <h3 className="cut">{name}</h3>}
      {letters.map((letter) => (
        <button key={letter.id} id={`letter ${keyOf(letter)}`} type="button" className={styles.row} aria-current={letter === picked || undefined} data-waits={letter.waits || undefined} onClick={() => onPick(letter)}>
          <span className={styles.lead}>{letter.waits ? <StatusDot status="waiting" /> : letter.kind === 'error' ? <Icon name="circle-x" size={13} color="var(--err)" /> : null}</span>
          <span className={styles.text}>
            <b className="cut">{letter.title}</b>
            <small className="cut">{letter.agent && <AgentGlyph agent={letter.agent} size={12} />}{letter.from}</small>
          </span>
          <time>{ago(letter.created)}</time>
        </button>
      ))}
    </section>
  )
}
