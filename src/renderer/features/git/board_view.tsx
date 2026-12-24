import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { Board, BoardCard, ForgeKey } from '../../../shared/forge'
import { dragCards } from '../../kit/drag_cards'
import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { MenuItem, MenuLine, MenuTitle, Select, useContextMenu } from '../../kit/menu'
import { Empty, Note } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import styles from './board.module.css'
import { PULL_STATES, Waiting } from './forge_parts'
import { ForgeProblem } from './forge_problem'
import shared from './git.module.css'
import { IssueView, StateIcon } from './issue_view'
import type { PlaceProps } from './issues_view'
import { Panes } from './panes'
import { itemOf } from './places'
import { startWork } from './start_work'
import { useReadAgain } from './use_read'

interface BoardViewProps extends PlaceProps {
  /** `acme/shop`: cards of it open here, those of others in the browser. */
  path: string
  repository: string
}

const boardKey = (root: string, source: string): string => `board of ${root} ${source}`

/** The GitHub Projects of the repository and its owner: one of them as a board. */
export function BoardView(props: BoardViewProps) {
  const { root, place } = props
  const { cwd, id: placeId } = place
  const { value: boards, error, again } = useReadAgain(`${cwd} boards`, () => api.forge.boards({ root, cwd }))
  const [chosen, setChosen] = useState(() => localStorage.getItem(boardKey(root, placeId)))
  if (error) return <ForgeProblem root={root} error={error} at={place} onAgain={again} />
  if (!boards) return <Waiting />
  const id = (boards.find((board) => board.id === chosen) ?? boards.find(({ closed }) => !closed) ?? boards[0])?.id
  if (id === undefined) return <Empty icon="square-kanban" title={t('int.no_projects')} hint={t('int.no_projects_hint')} />
  const choose = (next: string): void => {
    setChosen(next)
    localStorage.setItem(boardKey(root, placeId), next)
  }
  const picker = (
    <Select
      name={t('int.pick_project')} className={shared.choice} value={id} onChange={choose}
      options={boards.map(({ id: value, title, owner, closed }) => ({ value, label: title, hint: closed ? `${owner} · ${t('git.closed')}` : owner }))}
    />
  )
  return <OneBoard key={id} {...props} id={id} picker={picker} />
}

/** A card that was moved here, until the board that is read next shows it there itself. `over`: the board there was when the service had it. */
interface Moved {
  to: string | null
  over: Board | null
}

function OneBoard({ root, place, item, pick, path, repository, id, picker }: BoardViewProps & { id: string; picker: ReactNode }) {
  const { cwd } = place
  const { value: board, error } = useLiveState(live.forge.board, { root, cwd, id })
  const [query, setQuery] = useState('')
  const [repo, setRepo] = useState('')
  const [moved, setMoved] = useState<Readonly<Record<string, Moved>>>({})
  const cards = useMemo(() => (board?.cards ?? []).map((card) => {
    const move = moved[card.id]
    return move && (move.over === null || move.over === board) ? { ...card, status: move.to } : card
  }), [board, moved])
  const repos = useMemo(() => [...new Set(cards.map((card) => card.repo).filter(Boolean))].sort(), [cards])
  const words = query.trim().toLowerCase()
  const shown = cards.filter((card) => (!repo || card.repo === repo) && `${card.title} #${card.number} ${card.repo}`.toLowerCase().includes(words))

  const keyOf = (card: BoardCard): ForgeKey | null => (card.kind !== 'draft_issue' && card.repo.toLowerCase() === path.toLowerCase() ? { root, cwd, id: `github:${card.number}` } : null)
  const openCard = (card: BoardCard): void => {
    const key = keyOf(card)
    if (!key) {
      if (card.url || board?.url) void attempt(() => api.app.openLink(card.url || board!.url))
    } else if (card.kind === 'pull_request') goTo({ place: 'git', view: 'pulls', item: itemOf(repository, key.id) }, root)
    else pick(key.id)
  }
  const move = async (card: string, to: string | null): Promise<void> => {
    if (!board || cards.find((one) => one.id === card)?.status === to) return
    const put = (next: Moved | null): void => setMoved(({ [card]: _, ...others }) => (next ? { ...others, [card]: next } : others))
    put({ to, over: null })
    const ok = await attempt(async () => (await api.forge.moveCard({ root, cwd }, { id, field: board.field }, card, to), true))
    // What the service was asked before the move does not know it yet.
    put(ok ? { to, over: board } : null)
  }
  const start = (card: BoardCard): void => {
    const key = keyOf(card)
    const kind = card.kind === 'pull_request' ? 'pull' : 'issue'
    const label = card.number ? (key ? `#${card.number}` : `${card.repo}#${card.number}`) : ''
    if (key) void startWork(key, kind, label)
    else openOverlay('launcher', { source: { kind, id: card.id, label, title: card.title, url: card.url || null, text: [card.title, card.url].filter(Boolean).join('\n') } })
  }

  const [menu, openMenu] = useContextMenu<string>((at) => {
    const card = cards.find((one) => one.id === at)
    if (!card || !board) return null
    const isOver = card.state === 'closed' || card.state === 'merged'
    return (
      <>
        {!isOver && <MenuItem icon="play" onClick={() => start(card)}>{t('git.start_task')}</MenuItem>}
        {card.url && <MenuItem icon="external-link" onClick={() => void attempt(() => api.app.openLink(card.url))}>{t('git.open_browser')}</MenuItem>}
        {card.url && <MenuItem icon="link" onClick={() => void navigator.clipboard.writeText(card.url)}>{t('pr.copy_link')}</MenuItem>}
        {board.field !== null && <MenuLine />}
        {board.field !== null && <MenuTitle>{t('forge.move_to')}</MenuTitle>}
        {board.field !== null && [...board.columns, { id: null, name: t('int.no_status') }].map((column) => <MenuItem key={column.id ?? ''} checked={card.status === column.id} onClick={() => void move(card.id, column.id)}>{column.name}</MenuItem>)}
      </>
    )
  })
  if (error && !board) return <ForgeProblem root={root} error={error} at={place} />

  const isKnown = (status: string | null): boolean => board!.columns.some((column) => column.id === status)
  const lost = board ? shown.filter(({ status }) => !isKnown(status)) : []
  const columns = board ? [...board.columns.map((column) => ({ ...column, cards: shown.filter(({ status }) => status === column.id) })), ...(lost.length > 0 || board.columns.length === 0 ? [{ id: '', name: t('int.no_status'), cards: lost }] : [])] : []
  return (
    <Panes picked={item !== null} onClose={() => pick(null)} wide>
      <div className={shared.side}>
        <div className={styles.tools}>
          {picker}
          <Field small icon="search" className={styles.find} value={query} onChange={setQuery} placeholder={t('forge.find_card')} aria-label={t('forge.find_card')} onEscape={query ? () => setQuery('') : undefined} />
          {repos.length > 1 && <Select bare name={t('review.repository')} value={repo} options={[{ value: '', label: t('int.all_repos') }, ...repos.map((one) => ({ value: one, label: one }))]} onChange={setRepo} />}
        </div>
        {board?.more && <Note>{t('forge.board_more', { n: board.cards.length })}</Note>}
        {!board ? <Waiting /> : (
          <div className={styles.board} role="group" aria-label={t('int.projects')} onPointerDown={(event) => board.field !== null && dragCards<string>(event, NONE, ([card], column) => void move(card!, column || null))}>
            {columns.map((column) => (
              <section key={column.id} className={styles.column} data-column={column.id} aria-label={column.name}>
                <header><h2 className="cut">{column.name}</h2><span>{column.cards.length}</span></header>
                <div className={styles.cards} data-cards>{column.cards.map((card) => <Card key={card.id} card={card} isOpen={item !== null && keyOf(card)?.id === item} withRepo={repos.length > 1} onOpen={openCard} onMenu={openMenu} />)}</div>
              </section>
            ))}
          </div>
        )}
        {menu}
      </div>
      {item && <div className={shared.detail}><IssueView key={item} of={{ root, cwd, id: item }} at={place} onClose={() => pick(null)} /></div>}
    </Panes>
  )
}

const NONE: ReadonlySet<string> = new Set()

interface CardProps {
  card: BoardCard
  isOpen: boolean
  withRepo: boolean
  onOpen: (card: BoardCard) => void
  onMenu: (event: MouseEvent, id: string) => void
}

function Card({ card, isOpen, withRepo, onOpen, onMenu }: CardProps) {
  const { id, kind, title, number, repo, state } = card
  const at = useRef<HTMLElement>(null)
  // The page of a card takes room from the board: the card stays in sight.
  useEffect(() => {
    if (isOpen) at.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [isOpen])
  const [icon, color, says] = PULL_STATES[state]
  const press = (event: KeyboardEvent): void => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return
    event.preventDefault()
    onOpen(card)
  }
  return (
    <article ref={at} className={styles.card} data-task={id} data-open={isOpen || undefined} tabIndex={0} aria-label={title} onClick={() => onOpen(card)} onKeyDown={press} onContextMenu={(event) => onMenu(event, id)}>
      <p>{title}</p>
      <footer>
        {kind === 'pull_request' ? <span role="img" aria-label={t(says)} className="fixed row"><Icon name={icon} size={13} color={color} /></span> : kind === 'issue' ? <StateIcon open={state === 'open'} size={13} /> : <Icon name="circle-dashed" size={13} />}
        <span className="cut grow">{kind === 'draft_issue' ? t('forge.draft_card') : `${withRepo ? repo : ''}#${number}`}</span>
        <IconButton icon="ellipsis" size={22} tip={t('common.more')} onClick={(event) => onMenu(event, id)} />
      </footer>
    </article>
  )
}
