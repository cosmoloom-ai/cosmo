import { memo, type MouseEvent, type ReactNode } from 'react'
import type { Tree } from '../../../shared/worktrees'
import { speaker, type Work } from '../../../shared/work'
import { Icon } from '../../kit/icon'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { clashTip } from '../../lib/clashes'
import { counted, t, useLocale } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { AskButtons } from '../work/asks'
import { isDecision, saying } from '../work/work'
import { factsOf, linkName, treeName } from '../worktrees/names'
import styles from './board.module.css'

interface CardProps {
  tree: Tree
  /** Its project, when several are open. */
  project: string | undefined
  parent: string | undefined
  work: Work | undefined
  sessions: number
  /** The keyboard starts here. */
  first: boolean
  onOpen: (id: string) => void
  onContextMenu: (event: MouseEvent, id: string) => void
}

/** Links shown on a card. */
const MOST_LINKS = 2

/** A worktree: what it is for, who works in it, what changed, and what an agent said of it. */
export const TreeCard = memo(function TreeCard({ tree, project, parent, work, sessions, first, onOpen, onContextMenu }: CardProps) {
  useLocale()
  const { path, branch, pinned, muted, comment, pull, clashes } = tree
  const name = treeName(tree)
  const who = work && speaker(work)
  const ask = who?.asks[0]
  const links = tree.links.filter(({ url }) => url !== pull?.url).slice(0, MOST_LINKS)
  return (
    <article tabIndex={first ? 0 : -1} data-task={path} data-testid="tree-card" aria-label={[name, project, who && saying(who)].filter(Boolean).join(', ')} className={styles.card} onClick={() => onOpen(path)} onContextMenu={(event) => onContextMenu(event, path)}>
      <header><b data-tip={name} data-tip-when="cut">{name}</b>{pinned && <Icon name="pin" size={12} />}{muted && <Icon name="bell-off" size={12} />}{project && <small>{project}</small>}</header>
      {parent && <span className={styles.part}><Icon name="corner-down-right" size={12} /><span className="cut">{t('worktrees.part_of', { name: parent })}</span></span>}
      {who && (
        <div className={styles.live} data-status={who.status}>
          <StatusDot status={who.status} label={t(`work.status.${who.status}`)} /><AgentGlyph agent={who.agent} size={13} />
          <span className="cut" data-tip={`${who.title}\n${saying(who)}`}>{who.title === name ? saying(who) : `${who.title}: ${saying(who)}`}</span>
          {sessions > 1 && <small data-tip={t('board.sessions', { n: sessions })}>+{sessions - 1}</small>}
          {ask && isDecision(ask) && <span className={styles.answers} onClick={(event) => event.stopPropagation()}><AskButtons work={who} ask={ask} /></span>}
        </div>
      )}
      {comment.trim() && <p data-tip={comment.trim()} data-tip-when="cut">{comment.trim()}</p>}
      <footer>
        {branch !== null && branch !== name && <span className={styles.branch} data-tip={branch} data-tip-when="cut">{branch}</span>}
        <span className={styles.facts}>{factsOf(tree)}</span>
        {clashes.length > 0 && <span className={styles.clash} data-tip={clashTip(clashes)} role="img" aria-label={clashTip(clashes)}><Icon name="git-merge" size={12} /></span>}
        {(pull || links.length > 0) && (
          <span className={styles.links}>
            {pull && <Go url={pull.url} tone={pull.failed ? 'err' : pull.review === 'APPROVED' ? 'ok' : undefined} tip={pullTip(tree)}><Icon name="git-pull-request" size={12} />{pull.number}</Go>}
            {links.map(({ url, key }) => <Go key={url} url={url} tip={url}>{linkName(url, key)}</Go>)}
          </span>
        )}
      </footer>
    </article>
  )
})

const Go = ({ url, tip, tone, children }: { url: string; tip: string; tone?: 'ok' | 'err'; children: ReactNode }) => (
  <button type="button" tabIndex={-1} className={styles.link} data-tone={tone} data-tip={tip} onClick={(event) => { event.stopPropagation(); void attempt(() => api.app.openLink(url)) }}>{children}</button>
)

/** The pull request's number, and what keeps it from being merged. */
export function pullTip({ pull }: Pick<Tree, 'pull'>): string {
  if (!pull) return ''
  const { number, draft, review, failed, pending } = pull
  return [
    t('board.pull', { n: number }), draft && t('side.pr_draft'), review === 'APPROVED' && t('side.pr_approved'), review === 'CHANGES_REQUESTED' && t('side.pr_changes'),
    failed > 0 && counted('side.pr_failed', failed), pending > 0 && counted('side.pr_pending', pending)
  ].filter(Boolean).join(' · ')
}
