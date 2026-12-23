import type { StashRow } from '../../../shared/git'
import type { Checkout } from '../../../shared/review'
import type { Tree } from '../../../shared/worktrees'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, Select, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { clashTip } from '../../lib/clashes'
import { ago, t } from '../../lib/i18n'
import { api, live, useLive, useLiveState } from '../../lib/ipc'
import { Changes, Problem } from '../review/changes'
import { LineCounts } from '../review/counts'
import { tellDone } from '../review/steps'
import styles from './git.module.css'
import type { ViewProps } from './git_page'
import { Rows } from './panes'

const nameOf = ({ is_main, name }: Tree): string => (is_main ? t('forge.main_folder') : name)

/** Every checkout of the project with what is changed in it; the picked one beside them. */
export function ChangesView({ root, item, pick }: ViewProps) {
  const { value: list, error } = useLiveState(live.worktrees.list, root)
  const trees = list?.trees.filter(({ gone }) => !gone) ?? []
  const current = trees.find(({ path }) => path === item) ?? trees[0]
  const stashes = useLive(live.git.places, current && !current.members ? { root, cwd: current.path } : null)?.stashes ?? []
  if (!current) return error ? <Problem at={{ root, cwd: root }} kind={error.kind} message={error.message} /> : list ? <Changes root={root} cwd={root} run={null} /> : null
  const alone = trees.length === 1 && stashes.length === 0
  const at = { root, cwd: current.path }
  return (
    <>
      {!alone && (
        <div className={styles.pick}>
          <Select name={t('forge.checkout')} value={current.path} options={trees.map((tree) => ({ value: tree.path, label: nameOf(tree) }))} onChange={pick} />
          {stashes.length > 0 && <Menu align="end" trigger={<Button icon="archive">{stashes.length}</Button>}>{stashes.map((stash) => <SubMenu key={stash.ref + stash.hash} label={stash.message}><StashItems at={at} stash={stash} /></SubMenu>)}</Menu>}
        </div>
      )}
      <div className={styles.panes} data-alone={alone || undefined} data-checkouts="">
        {!alone && (
          <div className={styles.side}>
            <Rows label={t('forge.checkouts')} items={trees} keyOf={({ path }) => path} picked={current.path} height={46} pick={({ path }) => pick(path)}>{(tree) => <Folder root={root} tree={tree} />}</Rows>
            {stashes.length > 0 && (
              <div className="scroll" style={{ flex: 'none', maxHeight: '40%' }}>
                <div className={styles.title}>{t('forge.stashes')}</div>
                {stashes.map((stash) => <Stash key={stash.ref + stash.hash} at={at} stash={stash} />)}
              </div>
            )}
          </div>
        )}
        <div className={styles.detail}><Changes key={current.path} root={root} cwd={current.path} run={null} /></div>
      </div>
    </>
  )
}

function Folder({ root, tree }: { root: string; tree: Tree }) {
  const counts = useLive(live.review.counts, { root, cwd: tree.path, run: null })
  const { status, branch, name, comment, clashes, is_main } = tree
  const says = is_main ? branch : [branch !== name && branch, comment].filter(Boolean).join(' · ')
  return (
    <>
      <Icon name={tree.members ? 'folders' : is_main ? 'house' : 'git-branch'} size={14} />
      <span className={styles.two}>
        <span className="cut" data-tip={nameOf(tree)} data-tip-when="cut">{nameOf(tree)}</span>
        {says && <span className={styles.under}><span className="cut" data-tip={says} data-tip-when="cut">{says}</span></span>}
      </span>
      {clashes.length > 0 && <span role="img" aria-label={t('radar.title')} data-tip={clashTip(clashes)}><Icon name="circle-alert" size={14} color="var(--err)" /></span>}
      {status && (status.ahead > 0 || status.behind > 0) && <span className={styles.end}>{[status.ahead > 0 && `↑${status.ahead}`, status.behind > 0 && `↓${status.behind}`].filter(Boolean).join(' ')}</span>}
      {counts && counts.files > 0 && <LineCounts added={counts.added} removed={counts.removed} tip={t('changes.files', { n: counts.files })} />}
    </>
  )
}

const takeBack = async (at: Checkout, stash: StashRow, how: 'apply' | 'pop'): Promise<void> => {
  if (await attempt(async () => (await api.git.takeStash(at, stash, how), true), t('forge.stash_conflicts'))) toast({ title: t('forge.stash_back'), tone: 'ok' })
}
const drop = async (at: Checkout, stash: StashRow): Promise<void> => {
  const undo = await attempt(() => api.git.dropStash(at, stash))
  if (undo !== undefined) tellDone(t('forge.stash_dropped'), undo)
}

/** Changes that were put away. */
function Stash({ at, stash }: { at: Checkout; stash: StashRow }) {
  return (
    <div className={styles.row} style={{ height: 34 }}>
      <Icon name="archive" size={14} />
      <span className="cut grow" data-tip={stash.message} data-tip-when="cut">{stash.message}</span>
      <span className={styles.end}>{ago(stash.time)}</span>
      <span className={styles.does}>
        <IconButton icon="undo-2" size={24} iconSize={13} tip={t('forge.stash_take')} onClick={() => void takeBack(at, stash, 'pop')} />
        <IconButton icon="copy" size={24} iconSize={13} tip={t('forge.stash_copy')} onClick={() => void takeBack(at, stash, 'apply')} />
        <IconButton icon="trash" size={24} iconSize={13} tip={t('common.delete')} onClick={() => void drop(at, stash)} />
      </span>
    </div>
  )
}

const StashItems = ({ at, stash }: { at: Checkout; stash: StashRow }) => (
  <>
    <MenuItem icon="undo-2" onClick={() => void takeBack(at, stash, 'pop')}>{t('forge.stash_take')}</MenuItem>
    <MenuItem icon="copy" onClick={() => void takeBack(at, stash, 'apply')}>{t('forge.stash_copy')}</MenuItem>
    <MenuItem icon="trash" danger onClick={() => void drop(at, stash)}>{t('common.delete')}</MenuItem>
  </>
)
