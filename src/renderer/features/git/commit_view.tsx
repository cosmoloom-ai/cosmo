import type { ReactNode } from 'react'
import type { CommitDetail } from '../../../core/git'
import type { Comparison } from '../../../shared/git'
import type { Checkout } from '../../../shared/review'
import { IconButton } from '../../kit/button'
import { Menu } from '../../kit/menu'
import { Person } from '../../kit/status'
import { ago, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { FilesDiff } from './files_diff'
import styles from './git.module.css'
import { Back } from './panes'
import { useRead } from './use_read'

/** A commit: what it says and what it changed. */
export function CommitView({ at, hash, menu, onClose }: { at: Checkout; hash: string; menu: (commit: CommitDetail) => ReactNode; onClose: () => void }) {
  const { value: commit, error } = useRead(`${at.cwd}\0${hash}`, () => api.git.commit(at, hash))
  if (!commit) return error ? <div className={styles.quiet}>{error}</div> : null
  return (
    <>
      <header className={styles.head}>
        <Back onClick={onClose} />
        <div style={{ minWidth: 0 }}>
          <h2>{commit.subject}</h2>
          <div className={styles.facts}><Person name={commit.author} size={16} />{commit.author}<span>{ago(commit.time)}</span><code>{commit.hash.slice(0, 10)}</code></div>
        </div>
        <div className={styles.actions}>
          <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>{menu(commit)}</Menu>
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </div>
      </header>
      {commit.body && <div className={styles.words}>{commit.body}</div>}
      <FilesDiff files={commit.files} load={({ path, old_path }) => api.git.commitDiff(at, commit.hash, { path, old_path: old_path ?? null })} />
    </>
  )
}

/** Two places in the history beside each other: what `to` has that `from` has not. */
export function CompareView({ at, from, to, onSwap, onClose }: { at: Checkout; from: string; to: string; onSwap: () => void; onClose: () => void }) {
  const { value: found, error } = useRead<Comparison>(`${at.cwd}\0${from}\0${to}`, () => api.git.compare(at, from, to))
  return (
    <>
      <header className={styles.head}>
        <Back onClick={onClose} />
        <div style={{ minWidth: 0 }}>
          <h2>{t('forge.comparison', { to: short(to), from: short(from) })}</h2>
          {found && <div className={styles.facts}>{t('forge.commits_more', { n: found.commits.length })}{found.behind > 0 && <span>{t('forge.commits_less', { n: found.behind })}</span>}</div>}
        </div>
        <div className={styles.actions}>
          <IconButton icon="arrow-left-right" tip={t('forge.swap')} onClick={onSwap} />
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </div>
      </header>
      {error ? <div className={styles.quiet}>{error}</div> : found && <FilesDiff files={found.files} load={({ path, old_path }) => api.git.compareDiff(at, from, to, { path, old_path: old_path ?? null })} />}
    </>
  )
}
const short = (rev: string): string => (/^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 7) : rev)
