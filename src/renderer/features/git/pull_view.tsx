import { useState } from 'react'
import type { ReviewVerb } from '../../../core/review/github'
import type { ForgeKey, PullPage, PullRow } from '../../../shared/forge'
import type { LaunchPlace } from '../../../shared/launch'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { Fold } from '../../kit/fold'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { ago, t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { goTo, openOverlay, type Overlays } from '../../lib/nav'
import { LineCounts } from '../review/counts'
import { MergeButton } from '../review/merge_button'
import { type FileOf, FilesDiff } from './files_diff'
import { askAgent, OutcomeIcon, PULL_STATES, Waiting } from './forge_parts'
import { Follow } from './follow'
import { type Asked, ForgeProblem } from './forge_problem'
import styles from './git.module.css'
import { JobLog } from './job_log'
import { Back } from './panes'
import { startWork } from './start_work'
import { Conversation, useWriting, WriteBox } from './talk'
import { useRead } from './use_read'

type Tab = 'talk' | 'files' | 'checks'

interface PullViewProps {
  of: ForgeKey
  at: Asked
  /** The others of the list: one of them may be what this stands on. */
  pulls: readonly PullRow[]
  pick: (id: string) => void
  onClose: () => void
}

/** A pull request: what is said about it, what it changes and whether its checks pass. */
export function PullView({ of, at, pulls, pick, onClose }: PullViewProps) {
  const [tab, setTab] = useState<Tab>('talk')
  const { value: pull, error } = useLiveState(live.forge.pull, of)
  if (error && !pull) return <><div className={styles.head}><Back onClick={onClose} /></div><ForgeProblem root={of.root} error={error} at={at} /></>
  if (!pull) return <Waiting />
  const failed = pull.checks.filter(({ state }) => state === 'failed').length
  const hasFiles = pull.can.includes('files')
  const isOpen = pull.state === 'open' || pull.state === 'draft'
  return (
    <>
      <Head of={of} pull={pull} pulls={pulls} failed={failed} onClose={onClose} />
      {pull.layers && pull.layers.length > 1 && <Stack of={of} pull={pull} pick={pick} />}
      <div className={styles.tabs}>
        <Segments label={t('git.pulls')} value={tab} onChange={setTab} items={[
          { value: 'talk', label: t('forge.conversation') },
          ...(hasFiles ? [{ value: 'files' as const, label: t('forge.files_n', { n: pull.files }) }] : []),
          { value: 'checks', label: failed > 0 ? t('git.failed_n', { n: failed }) : t('git.checks') }
        ]} />
        <LineCounts added={pull.added} removed={pull.removed} />
      </div>
      {isOpen && pull.can.includes('standing') && <Follow of={of} worktree={isAlone(of) ? treeFor(of, pull) : undefined} />}
      {pull.warning && <div className={styles.warning}><Note>{t('forge.part_missing', { reason: pull.warning })}</Note></div>}
      {tab === 'talk' ? <><Conversation of={of} author={pull.author} created={pull.created} body={pull.body} talk={pull.talk} onAsk={isOpen && pull.can.includes('commentsBrief') ? (thread) => void askAgent(of.root, () => api.forge.askToAddress(of, thread), isAlone(of) ? treeFor(of, pull) : undefined) : undefined} /><Write of={of} pull={pull} /></>
        : tab === 'files' ? <Files of={of} version={`${pull.updated} ${pull.added} ${pull.removed}`} /> : <Checks of={of} pull={pull} failed={failed} />}
    </>
  )
}

/** What a worktree for its branch is made from. The project's own repository on GitHub knows pull requests, also those of forks; elsewhere the branch is taken. */
const treeFor = ({ id }: ForgeKey, { number, branch }: PullPage): Overlays['worktree']['create'] => (id.startsWith('github:') ? { pr: number } : { name: branch, from: `origin/${branch}` })
/** Where a task for it works: in its checkout, else in a worktree of its branch. */
function placeFor(of: ForgeKey, { number, branch, checkout }: PullPage): LaunchPlace | undefined {
  if (checkout !== null) return { kind: 'tree', path: checkout }
  return !isAlone(of) ? undefined : of.id.startsWith('github:') ? { kind: 'pull', number } : { kind: 'new', base: `origin/${branch}` }
}
/** Gives the failed checks to an agent in the checkout of the branch. */
const fixChecks = (of: ForgeKey, pull: PullPage): Promise<void> => askAgent(of.root, () => api.forge.askToFixChecks(of), isAlone(of) ? treeFor(of, pull) : undefined)
/** The project is the repository: a worktree of the project is one of it. */
const isAlone = ({ root, cwd }: ForgeKey): boolean => root === cwd

function Head({ of, pull, pulls, failed, onClose }: { of: ForgeKey; pull: PullPage; pulls: readonly PullRow[]; failed: number; onClose: () => void }) {
  const [closing, setClosing] = useState(false)
  const { root, cwd } = of
  const { number, name, title, state, author, branch, into, updated, url, checkout, conflicts, verdict, checks, talk, layers, can } = pull
  const [icon, color, says] = PULL_STATES[state]
  const isOpen = state === 'open' || state === 'draft'
  const comments = talk.some((item) => item.kind === 'thread' && !item.resolved)
  const below = isOpen && !layers && can.includes('stack') ? pulls.find((other) => other.branch === into && other.id !== pull.id) : undefined
  const waits = conflicts || failed > 0 || verdict === 'changes' || verdict === 'needed' || checks.some((check) => check.state === 'running')
  return (
    <header className={styles.head}>
      <Back onClick={onClose} />
      <div style={{ minWidth: 0 }}>
        <h2>{title}</h2>
        <div className={styles.facts}>
          <Icon name={icon} size={13} color={color} />{t(says)}<span>{name}</span><span>{author}</span>
          <code data-tip={branch} data-tip-when="cut">{branch}</code><Icon name="arrow-right" size={11} /><code>{into}</code>
          {updated !== null && <span>{ago(updated)}</span>}
          {conflicts && <span style={{ color: 'var(--err)' }}>{t('pr.conflicts')}</span>}
        </div>
      </div>
      <div className={styles.actions}>
        {isOpen && can.includes('merge') && <MergeButton at={{ root, cwd }} pull={{ number, draft: state === 'draft' }} into={into} waits={waits} />}
        {state === 'draft' && can.includes('markReady') && <Button kind="primary" onClick={() => void attempt(() => api.forge.markReady(of))}>{t('int.mark_ready')}</Button>}
        {!can.includes('merge') && <Button icon="external-link" onClick={() => void attempt(() => api.app.openLink(url))}>{t('git.open_browser')}</Button>}
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
          {isOpen && <MenuItem icon="play" onClick={() => void startWork(of, 'pull', name, placeFor(of, pull))}>{t('git.start_task')}</MenuItem>}
          {isOpen && comments && can.includes('commentsBrief') && <MenuItem icon="message-square" onClick={() => void askAgent(root, () => api.forge.askToAddress(of, null), isAlone(of) ? treeFor(of, pull) : undefined)}>{t('forge.address')}</MenuItem>}
          {isOpen && failed > 0 && can.includes('checksBrief') && <MenuItem icon="bot" onClick={() => void fixChecks(of, pull)}>{t('pr.fix_checks')}</MenuItem>}
          {checkout !== null ? <MenuItem icon="folder-git-2" onClick={() => goTo({ place: 'git', view: 'changes', item: checkout }, root)}>{t('forge.show_worktree')}</MenuItem>
            : isOpen && isAlone(of) && <MenuItem icon="folder-git-2" onClick={() => openOverlay('worktree', { create: treeFor(of, pull) })}>{t('forge.new_worktree')}</MenuItem>}
          {below && <MenuItem icon="layers" onClick={() => void attempt(() => api.forge.stack(of, below.id))}>{t('pr.stack_above', { n: below.number, title: below.title })}</MenuItem>}
          <MenuLine />
          <MenuItem icon="external-link" onClick={() => void attempt(() => api.app.openLink(url))}>{t('git.open_browser')}</MenuItem>
          <MenuItem icon="link" onClick={() => void navigator.clipboard.writeText(url)}>{t('pr.copy_link')}</MenuItem>
          {state !== 'merged' && can.includes('setOpen') && <MenuLine />}
          {isOpen && can.includes('setOpen') && <MenuItem icon="circle-x" danger onClick={() => setClosing(true)}>{t('pr.close')}</MenuItem>}
          {state === 'closed' && can.includes('setOpen') && <MenuItem icon="rotate-ccw" onClick={() => void attempt(() => api.forge.setOpen(of, 'pull', true))}>{t('pr.reopen')}</MenuItem>}
        </Menu>
        <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
      </div>
      {closing && <Confirm danger title={t('pr.close_title', { n: number })} text={t('pr.close_body')} action={t('pr.close')} onClose={() => setClosing(false)} onConfirm={() => api.forge.setOpen(of, 'pull', false)} />}
    </header>
  )
}

/** The pull requests that stand on top of each other. */
function Stack({ of, pull: { id, layers }, pick }: { of: ForgeKey; pull: PullPage; pick: (id: string) => void }) {
  const [asking, setAsking] = useState(false)
  const all = layers!
  const at = all.findIndex((layer) => layer.id === id)
  const through = all.slice(0, at + 1).filter(({ state }) => state === 'open' || state === 'draft')
  const merge = async (): Promise<void> => {
    const isQueued = await api.forge.mergeStack(of)
    toast({ title: t(isQueued ? 'forge.stack_queued' : 'forge.stack_merging', { n: through.length }), tone: 'ok' })
  }
  return (
    <nav className={styles.stack} aria-label={t('forge.stack')}>
      <Icon name="layers" size={13} />
      {all.map((layer) => (
        <button key={layer.id} type="button" aria-current={layer.id === id || undefined} data-tip={layer.title} onClick={() => pick(layer.id)}>
          {layer.checks ? <OutcomeIcon state={layer.checks} size={12} /> : <Icon name={PULL_STATES[layer.state][0]} size={12} color={PULL_STATES[layer.state][1]} />}<span className="cut">#{layer.number} {layer.title}</span>
        </button>
      ))}
      {through.length > 1 && <Button small kind="ghost" onClick={() => setAsking(true)}>{t('forge.merge_stack', { n: through.length })}</Button>}
      {asking && <Confirm title={t('forge.merge_stack_title', { n: through.length })} text={<span style={{ whiteSpace: 'pre-line' }}>{through.map(({ number, title }) => `#${number} ${title}`).join('\n')}</span>} action={t('forge.merge_stack', { n: through.length })} onClose={() => setAsking(false)} onConfirm={merge} />}
    </nav>
  )
}

/** A comment, or with it a verdict on the pull request. */
function Write({ of, pull: { state, can } }: { of: ForgeKey; pull: PullPage }) {
  const { text, setText, busy, send } = useWriting(`${of.cwd} ${of.id}`)
  const review = (verb: ReviewVerb): void => void send(() => api.forge.review(of, verb, text))
  const canReview = can.includes('review') && (state === 'open' || state === 'draft')
  return (
    <WriteBox text={text} setText={setText}>
      {canReview && <Button small kind="ghost" icon="file-pen" disabled={busy || !text.trim()} tip={text.trim() ? undefined : t('forge.say_what')} onClick={() => review('request-changes')}>{t('forge.request_changes')}</Button>}
      {canReview && <Button small kind="ghost" icon="check" disabled={busy} onClick={() => review('approve')}>{t('forge.approve')}</Button>}
      <Button small disabled={busy || !text.trim()} onClick={() => void send(() => api.forge.comment(of, 'pull', text))}>{t('pr.comment')}</Button>
    </WriteBox>
  )
}

function Files({ of, version }: { of: ForgeKey; version: string }) {
  const { value: files, error, change } = useRead(`${of.cwd}\0${of.id}\0${version}`, () => api.forge.files(of))
  const setViewed = async ({ path }: FileOf, viewed: boolean): Promise<void> => {
    const mark = (on: boolean): void => change((now) => now.map((file) => (file.path === path ? { ...file, viewed: on } : file)))
    mark(viewed)
    if (!(await attempt(async () => (await api.forge.setViewed(of, path, viewed), true)))) mark(!viewed)
  }
  if (error) return <div className={styles.quiet}>{error}</div>
  if (!files) return <Waiting />
  return <FilesDiff key={version} files={files} load={({ path }) => api.forge.fileDiff(of, path)} setViewed={(file, viewed) => void setViewed(file, viewed)} />
}

function Checks({ of, pull, failed }: { of: ForgeKey; pull: PullPage; failed: number }) {
  const [open, setOpen] = useState<string | null>(null)
  if (pull.checks.length === 0) return <div className={styles.quiet}>{t('git.no_checks')}</div>
  return (
    <div className={styles.checks}>
      {failed > 0 && <div className={styles.check}><span className="grow dim">{t('forge.fix_hint')}</span><Button small icon="bot" onClick={() => void fixChecks(of, pull)}>{t('git.fix_with_agent')}</Button></div>}
      {pull.checks.map(({ name, state, url, job }, i) => (
        <div key={`${name} ${i}`}>
          <button type="button" className={styles.check} aria-expanded={job === null ? undefined : open === job} onClick={() => (job === null ? void attempt(() => api.app.openLink(url)) : setOpen(open === job ? null : job))}>
            <OutcomeIcon state={state} /><span className="cut">{name}</span><span className={styles.end}><Icon name={job === null ? 'external-link' : open === job ? 'chevron-down' : 'chevron-right'} size={12} /></span>
          </button>
          {job !== null && <Fold open={open === job}><JobLog of={{ ...of, id: job }} /></Fold>}
        </div>
      ))}
    </div>
  )
}
