import { type CSSProperties, type MouseEvent, useState } from 'react'
import type { TreeFacts } from '../../../shared/trees'
import { speaker, type Work } from '../../../shared/work'
import type { Tree } from '../../../shared/worktrees'
import { IconButton } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { cx } from '../../kit/cx'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu, useContextMenu } from '../../kit/menu'
import { StatusDot } from '../../kit/status'
import { Cut } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { clashTip } from '../../lib/clashes'
import { bytes } from '../../lib/format'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { saying } from '../work/work'
import { factsOf, linkName, treeName } from './names'
import type { Row } from './order'
import { StatusChip } from './status'
import { type TreeActions, TreeItems } from './tree_items'
import styles from './worktrees.module.css'

interface TreeRowProps extends Omit<TreeActions, 'onRename'> {
  root: string
  row: Row
  all: readonly Tree[]
  facts: TreeFacts | undefined
  /** The sessions in it, the most urgent first. */
  work: readonly Work[]
  picked: boolean
  isFolded: boolean
  /** With the keys that are held: a click on the box, or one with a key on the row. */
  onPick: (event: Pick<MouseEvent, 'shiftKey'>) => void
  onFold: () => void
  onHover: (on: boolean) => void
}

/** Links shown on a row; all of them are a click away. */
const MOST_LINKS = 2

/** One checkout: what is going on in it, and everything one can do with it. A click goes there. */
export function TreeRow({ root, row: { tree, depth, inside }, all, facts, work, picked, isFolded, onPick, onFold, onHover, onOpen, ...actions }: TreeRowProps) {
  const [naming, setNaming] = useState<string | null>(null)
  const { path, branch, is_main, gone, pinned, muted, pull, card, comment, clashes } = tree
  const said = comment.trim().split('\n', 1)[0]!
  // A pull request that git knows has its sign already.
  const links = tree.links.filter(({ url }) => url !== pull?.url)
  const name = treeName(tree)
  const [first] = work
  const rename = (): void => {
    if (naming !== null && naming.trim() !== name) void attempt(() => api.worktrees.rename(root, path, naming))
    setNaming(null)
  }
  const items = <TreeItems root={root} tree={tree} all={all} onOpen={onOpen} onRename={() => setNaming(name)} {...actions} />
  const [menu, openMenu] = useContextMenu(() => items)
  const go = (event: MouseEvent): void => (!is_main && (event.metaKey || event.ctrlKey || event.shiftKey) ? onPick(event) : gone ? undefined : onOpen())
  return (
    <div
      className={styles.tree} data-testid="tree" data-path={path} data-glide={path} data-gone={gone || undefined} data-picked={picked || undefined} style={{ '--depth': depth } as CSSProperties}
      onPointerEnter={() => onHover(true)} onPointerLeave={() => onHover(false)} onContextMenu={(event) => openMenu(event)}
    >
      {naming === null && <button type="button" className={styles.go} data-go aria-label={[name, branch, first && saying(speaker(first))].filter(Boolean).join(', ')} aria-disabled={gone} onClick={go} />}
      {inside > 0 && <button type="button" tabIndex={-1} className={styles.fold} aria-expanded={!isFolded} aria-label={t(isFolded ? 'worktrees.unfold' : 'worktrees.fold')} onClick={onFold}><Icon name={isFolded ? 'chevron-right' : 'chevron-down'} size={13} /></button>}
      <span className={styles.lead}>
        <span>{first ? <StatusDot status={first.status} /> : <Icon name={is_main ? 'folder' : 'folder-git-2'} size={15} />}</span>
        {!is_main && <span className={styles.pick} onClickCapture={(event) => { event.stopPropagation(); onPick(event) }}><CheckBox on={picked} name={t('worktrees.choose', { name })} onChange={() => {}} /></span>}
      </span>
      <div className={styles.about}>
        {naming === null ? <div className={styles.head}><b className="cut">{name}</b>{pinned && <Icon name="pin" size={12} />}{muted && <Icon name="bell-off" size={12} />}{card && <StatusChip status={card} />}{isFolded && inside > 0 && <small>{t('worktrees.inside', { n: inside })}</small>}{branch !== null && branch !== name && <Cut className={styles.branch}>{branch}</Cut>}</div>
          : <Field small autoFocus aria-label={t('worktrees.rename')} value={naming} onChange={setNaming} onEnter={rename} onEscape={() => setNaming(null)} onBlur={rename} onFocus={(event) => event.target.select()} />}
        <div className={styles.now}>
          {first && <Cut className={styles.saying}>{work.length > 1 ? t('worktrees.and_more', { what: `${first.title}: ${saying(speaker(first))}`, n: work.length - 1 }) : `${first.title}: ${saying(speaker(first))}`}</Cut>}
          {!first && said && <Cut className={styles.saying}>{said}</Cut>}
          <span className={styles.facts}>{factsOf(tree)}</span>
          {clashes.length > 0 && <span className={cx('cut', styles.clash)} data-tip={clashTip(clashes)}>{t('worktrees.clash', { name: clashes.map((one) => one.name).join(', '), file: clashes[0]!.files[0]?.path ?? '' })}</span>}
        </div>
      </div>
      {facts?.ports.map((port) => <button key={port} type="button" className={styles.port} data-tip={t('worktrees.open_port', { port })} onClick={() => attempt(() => api.app.openLink(`http://localhost:${port}`))}>:{port}</button>)}
      {pull && <button type="button" className={styles.port} data-tip={pull.url} onClick={() => attempt(() => api.app.openLink(pull.url))}><Icon name="git-pull-request" size={12} />{pull.number}</button>}
      {links.slice(0, MOST_LINKS).map(({ url, key }) => <button key={url} type="button" className={styles.port} data-tip={url} onClick={() => attempt(() => api.app.openLink(url))}>{linkName(url, key)}</button>)}
      <span className={styles.size}>{facts === undefined ? '' : facts.size === null ? '…' : bytes(facts.size)}</span>
      <span className={styles.used}>{facts && facts.used > 0 ? ago(facts.used) : ''}</span>
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>{items}</Menu>
      {menu}
    </div>
  )
}
