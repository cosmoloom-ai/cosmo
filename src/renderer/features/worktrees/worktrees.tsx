import { type KeyboardEvent, useEffect, useMemo, useState } from 'react'
import type { Tree, TreeJob } from '../../../shared/worktrees'
import type { OverlayProps } from '../../app/overlays'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { Busy } from '../../kit/status'
import { Cut, Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { bytes } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive, useLiveState } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { useWork } from '../work/work'
import { openFolder } from '../workspaces/workspaces'
import { useProjectName } from '../workspaces/workspaces'
import { Cleanup } from './cleanup'
import { Chosen } from './chosen'
import { DeleteTrees } from './delete_tree'
import { Links } from './links'
import { NewTree } from './new_tree'
import { inOrder, nested, type Row, type Sort, SORTS } from './order'
import { Rows } from './rows'
import { Sparse } from './sparse'
import { workIn } from './work_in'
import styles from './worktrees.module.css'

/** A field to find one by, from this many on. */
const FILTER_FROM = 8
/** An order is worth choosing from this many on. */
const SORT_FROM = 3
const SORT = 'cosmo.trees.sort'
const FOLDED = 'cosmo.trees.folded'
const NO_WORK: never[] = []

const savedSort = (): Sort => SORTS.find((sort) => sort === localStorage.getItem(SORT)) ?? 'used'
const savedFolds = (root: string): ReadonlySet<string> => new Set((localStorage.getItem(`${FOLDED} ${root}`) ?? '').split('\n').filter(Boolean))

/** The project's worktrees: what is in each, making one, going there, tidying up. */
export default function Worktrees({ root: other, create, sparse, onClose }: OverlayProps<'worktree'>) {
  const here = useRoot()
  const root = other ?? here
  return root && <Window key={root} root={root} create={create} sparse={sparse} onClose={onClose} />
}

function Window({ root, create, sparse, onClose }: Omit<OverlayProps<'worktree'>, 'root'> & { root: string }) {
  const { value: list, error } = useLiveState(live.worktrees.list, root)
  const facts = useLive(live.trees.facts, root)
  const [page, setPage] = useState<'list' | 'cleanup' | { sparse: string }>(sparse === undefined ? 'list' : { sparse })
  const work = useWork() ?? NO_WORK
  const [leaving, setLeaving] = useState<readonly Tree[] | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [sort, setSort] = useState(savedSort)
  const [folded, setFolded] = useState(() => savedFolds(root))
  const [linking, setLinking] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const again = (): void => void api.trees.lookAgain(root)
    again()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [root])
  const trees = useMemo(() => {
    const all = list?.trees ?? []
    const paths = all.map(({ path }) => path)
    return inOrder(all, sort, facts, ({ path }) => workIn(work, root, path, paths)[0]?.group)
  }, [list, sort, facts, work, root])
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const found = trees.filter(({ name, branch, comment }) => words.every((word) => `${name} ${branch ?? ''} ${comment}`.toLocaleLowerCase().includes(word)))
  // What is looked for is found wherever it is: without what it is part of.
  const rows: Row[] = words.length ? found.map((tree) => ({ tree, depth: 0, inside: 0 })) : nested(trees, folded)
  const chosen = trees.filter(({ path, is_main }) => picked.has(path) && !is_main)
  const fold = (next: ReadonlySet<string>): void => {
    setFolded(next)
    localStorage.setItem(`${FOLDED} ${root}`, [...next].join('\n'))
  }
  const hosts = new Set(trees.flatMap(({ parent }) => parent ?? []))
  /** Escape gives up the choice before it closes the window. */
  const unpick = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !chosen.length || event.defaultPrevented) return
    event.preventDefault()
    setPicked(new Set())
  }
  const others = trees.filter(({ is_main }) => !is_main)
  const size = others.reduce((sum, { path }) => sum + (facts?.[path]?.size ?? 0), 0)
  const thin = typeof page === 'object' ? trees.find(({ path }) => path === page.sparse) : undefined
  // Another project's, not of the one on screen: it says whose.
  const elsewhere = useProjectName(root === useRoot() ? null : root)
  const title = page === 'list' ? [t('worktrees.title'), elsewhere].filter(Boolean).join(' · ') : page === 'cleanup' ? t('cleanup.title') : t('worktrees.sparse_of', { name: thin?.name ?? '' })

  return (
    <Dialog
      title={title} width={820} top={88} onClose={onClose} name={title} className={styles.dialog} bodyClass={styles.body}
      extra={page === 'list' ? <>{trees.length > FILTER_FROM && <Field small icon="search" className={styles.find} aria-label={t('worktrees.find')} placeholder={t('worktrees.find')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} />}{others.length >= SORT_FROM && <SortMenu sort={sort} onSort={(next) => { setSort(next); localStorage.setItem(SORT, next) }} onFold={hosts.size > 0 ? (all) => fold(all ? hosts : new Set()) : undefined} />}</> : <Button small icon="arrow-left" onClick={() => setPage('list')}>{t('worktrees.back')}</Button>}
      footer={page === 'list' && chosen.length > 0 ? <Chosen root={root} trees={chosen} onDelete={() => setLeaving(chosen)} onClear={() => setPicked(new Set())} /> : page === 'list' && others.length > 0 && <><span className={`start ${styles.sum}`}>{size > 0 ? t('worktrees.sum', { n: others.length, size: bytes(size) }) : t('worktrees.count', { n: others.length })}</span><Button icon="eraser" onClick={() => setPage('cleanup')}>{t('worktrees.clean_up')}</Button></>}
    >
      {page === 'cleanup' ? <Cleanup root={root} />
        : page !== 'list' ? thin && <Sparse root={root} tree={thin} onDone={() => setPage('list')} />
        : error ? <Empty icon="folder-git-2" title={t('wt.not_git')} hint={error.message} />
        : (
          <div className={styles.whole} onKeyDown={unpick}>
            <RepositoryAbove root={root} />
            {!list || trees.length > 0 ? <NewTree root={root} first={create} /> : <Empty icon="folder-git-2" title={t('wt.not_git')} hint={t('worktrees.not_git_hint')} />}
            <div className={styles.list} role="group" aria-label={t('worktrees.title')}>
              {!list && <div className={styles.waiting}><Busy>{t('worktrees.reading')}</Busy></div>}
              {list?.jobs.map((job) => <Job key={job.id} job={job} />)}
              <Rows root={root} rows={rows} all={trees} facts={facts} work={work} picked={picked} folded={folded} onPick={setPicked} onFold={(path) => fold(folded.has(path) ? new Set([...folded].filter((one) => one !== path)) : new Set([...folded, path]))} onClose={onClose} onDelete={setLeaving} onLinks={({ path }) => setLinking(path)} onSparse={({ path }) => setPage({ sparse: path })} />
              {others.length === 0 && trees.length > 0 && list?.jobs.length === 0 && <p className={styles.none}>{t('worktrees.none')}</p>}
              {found.length === 0 && words.length > 0 && <p className={styles.none}>{t('launch.no_match')}</p>}
            </div>
          </div>
        )}
      {linking !== null && <Links root={root} tree={trees.find(({ path }) => path === linking)} onClose={() => setLinking(null)} />}
      {leaving && <DeleteTrees root={root} trees={leaving} onClose={() => setLeaving(null)} onDone={() => setPicked(new Set())} />}
    </Dialog>
  )
}

/** A project that is a folder inside a repository: what a worktree is a copy of is said before one is made. */
function RepositoryAbove({ root }: { root: string }) {
  const [top, setTop] = useState<string | null>(null)
  useEffect(() => void api.worktrees.above(root).then(setTop, () => {}), [root])
  if (top === null) return null
  const [folder, repo] = [root, top].map((path) => path.split(/[\\/]/).at(-1)!) as [string, string]
  return <div className={styles.repo}><span>{t('wt.in_repo_body', { folder, repo })}</span><Button small onClick={() => void openFolder(top)}>{t('wt.open_repo', { repo })}</Button></div>
}

/** The order of the list, and folding all that is part of another. */
const SortMenu = ({ sort, onSort, onFold }: { sort: Sort; onSort: (sort: Sort) => void; onFold?: (all: boolean) => void }) => (
  <Menu align="end" trigger={<Button small kind="ghost" icon="arrow-up-down">{t(`worktrees.sort_${sort}`)}</Button>}>
    {SORTS.map((one) => <MenuItem key={one} checked={one === sort} onClick={() => onSort(one)}>{t(`worktrees.sort_${one}`)}</MenuItem>)}
    {onFold && <><MenuLine /><MenuItem icon="chevrons-down-up" onClick={() => onFold(true)}>{t('worktrees.fold_all')}</MenuItem><MenuItem icon="chevrons-up-down" onClick={() => onFold(false)}>{t('worktrees.unfold_all')}</MenuItem></>}
  </Menu>
)

/** A worktree on its way, or why it did not get there. */
const Job = ({ job: { id, name, step, line, failed } }: { job: TreeJob }) => (
  <div className={styles.job} data-testid="tree-job" data-failed={failed !== null || undefined}>
    <span className={styles.lead}>{failed !== null && <Icon name="circle-alert" size={15} />}</span>
    <div className={styles.about}>
      {failed === null ? <Busy>{t(`worktrees.step.${step || 'start'}`, { name: name || t('wt.generated_name') })}</Busy> : <b>{t(step === 'setup' ? 'worktrees.setup_failed' : 'worktrees.failed', { name })}</b>}
      {failed === null && line && <span className={styles.line}><Cut>{line}</Cut></span>}
      {failed !== null && <pre>{failed}</pre>}
    </div>
    {failed === null && step !== 'setup' && <Button small onClick={() => attempt(() => api.worktrees.cancel(id))}>{t('common.cancel')}</Button>}
    {failed !== null && step !== 'setup' && <Button small onClick={() => attempt(() => api.worktrees.retry(id))}>{t('worktrees.again')}</Button>}
    {failed !== null && <IconButton icon="x" tip={t('worktrees.dismiss')} onClick={() => attempt(() => api.worktrees.dismiss(id))} />}
  </div>
)
