import { useCallback, useDeferredValue, useMemo, useState } from 'react'
import type { Commit } from '../../../core/git'
import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'

import { Select, useContextMenu } from '../../kit/menu'
import { Chip, Empty } from '../../kit/text'
import { ago, t } from '../../lib/i18n'
import { live, useLive, useLiveState } from '../../lib/ipc'
import { Problem } from '../review/changes'
import { useRepository } from '../review/repositories'
import { useCommitMenu } from './commit_menu'
import { CommitView, CompareView } from './commit_view'
import styles from './git.module.css'
import type { ViewProps } from './git_page'
import { COMMIT_ROW, Graph, lanesWide } from './graph'
import { graphLines } from './graph_lines'
import { Panes, Rows } from './panes'
import { PlacesList } from './places_list'

const PAGE = 400
const COMPARE = /^(.+)\.\.\.(.+)$/

/** What happened in the repository: the commits as a graph, its branches and tags, and what is in a commit. */
export function HistoryView({ root, item, pick }: ViewProps) {
  const [folder, setFolder] = useState(root)
  const shown = useRepository(root, folder)
  const trees = useLive(live.worktrees.list, root)?.trees.filter(({ gone, members }) => !gone && !members) ?? []
  if (!shown) return null
  return (
    <History key={shown.cwd} root={root} cwd={shown.cwd} item={item} pick={pick}>
      {trees.length > 1 && <Select bare name={t('forge.checkout')} value={folder} options={trees.map(({ path, name, is_main }) => ({ value: path, label: is_main ? t('forge.main_folder') : name }))} onChange={setFolder} />}
      {shown.select}
    </History>
  )
}

function History({ root, cwd, item, pick, children }: ViewProps & { cwd: string; children: React.ReactNode }) {
  const [ref, setRef] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [query, setQuery] = useState('')
  /** The branches stand alone where they have no room beside the commits. */
  const [branches, setBranches] = useState(false)
  const at = useMemo(() => ({ root, cwd }), [root, cwd])
  const places = useLive(live.git.places, at)
  const { value: history, error } = useLiveState(live.git.history, { root, cwd, ref, limit })
  const commits = history?.commits ?? NONE
  const lines = useMemo(() => new Map(graphLines(commits).map((row, i) => [commits[i]!.hash, row])), [commits])
  const width = useMemo(() => lanesWide(commits), [commits])
  const words = useDeferredValue(query.trim().toLowerCase())
  const shown = useMemo(() => (words ? commits.filter(({ subject, author, hash, refs }) => `${subject} ${author} ${refs}`.toLowerCase().includes(words) || hash.startsWith(words)) : commits), [commits, words])

  const compare = useCallback((from: string, to: string) => pick(`${from}...${to}`), [pick])
  const [items, dialog] = useCommitMenu(at, places?.current ?? null, compare)
  const [menu, openMenu] = useContextMenu<Commit>(items)
  const compared = item ? COMPARE.exec(item) : null

  if (error && !history) return <Problem at={at} kind={error.kind} message={error.message} />
  if (!history) return null
  if (commits.length === 0 && ref === null) return <Empty icon="git-commit-horizontal" title={t('git.no_commits')} />
  return (
    <Panes picked={item !== null} onClose={() => pick(null)} wide places={{ open: branches }}>
      {places ? <PlacesList at={at} places={places} shown={ref} show={(next) => (setRef(next === ref ? null : next), setBranches(false))} compare={compare} onClose={() => setBranches(false)} /> : <div className={styles.places} />}
      <div className={styles.side}>
        <div className={styles.tools}>
          <span className={styles.narrow}><IconButton icon="git-branch" tip={t('git.branches')} onClick={() => setBranches(true)} /></span>
          <Field small icon="search" value={query} onChange={setQuery} placeholder={t('git.search')} aria-label={t('git.search')} onEscape={query ? () => setQuery('') : undefined} />
          {ref !== null && <Chip outline icon="x" tip={t('git.all_branches')} onClick={() => setRef(null)}><span className="cut">{ref}</span></Chip>}
          {children}
        </div>
        <Rows label={t('git.history')} items={shown} keyOf={({ hash }) => hash} picked={item} height={COMMIT_ROW} pick={({ hash }) => pick(hash)} menu={openMenu} className={styles.commit}>
          {(commit) => (
            <>
              {!words && <Graph commit={commit} lines={lines.get(commit.hash)!} width={width} />}
              <Refs refs={commit.refs} />
              <span className="cut grow" data-tip={commit.subject} data-tip-when="cut">{commit.subject}</span>
              {!item && <span className={`${styles.who} cut`}>{commit.author}</span>}
              <span className={styles.end}>{ago(commit.time)}</span>
            </>
          )}
        </Rows>
        {history.more && !words && <div className={styles.tools}><Chip onClick={() => setLimit(limit + PAGE * 5)}>{t('forge.older')}</Chip></div>}
      </div>
      {item && (
        <div className={styles.detail}>
          {compared ? <CompareView at={at} from={compared[1]!} to={compared[2]!} onSwap={() => compare(compared[2]!, compared[1]!)} onClose={() => pick(null)} />
            : <CommitView at={at} hash={item} onClose={() => pick(null)} menu={(commit) => items(commits.find(({ hash }) => hash === commit.hash) ?? { ...commit, refs: '', lane: 0, through: [], parent_lanes: [] })} />}
        </div>
      )}
      {menu}
      {dialog}
    </Panes>
  )
}
const NONE: readonly never[] = []

/** The names at a commit, the checked out one first; more than two are counted. */
function Refs({ refs }: { refs: string }) {
  if (!refs) return null
  const names = refs.split(', ').filter((name) => !name.endsWith('/HEAD')).map((name) => ({ name: name.replace(/^(HEAD -> |tag: )/, ''), head: name.startsWith('HEAD'), tag: name.startsWith('tag: ') }))
  return (
    <span className={styles.refs}>
      {names.slice(0, 2).map(({ name, head, tag }) => <span key={name} className={`${styles.ref} cut`} data-head={head || undefined} data-tag={tag || undefined} data-tip={name} data-tip-when="cut">{name}</span>)}
      {names.length > 2 && <span className={styles.ref} data-tip={names.slice(2).map(({ name }) => name).join('\n')}>+{names.length - 2}</span>}
    </span>
  )
}
