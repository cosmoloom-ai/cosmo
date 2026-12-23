import { type ReactNode, useState } from 'react'
import type { Commit } from '../../../core/git'
import type { ResetMode } from '../../../shared/git'
import type { Checkout } from '../../../shared/review'
import { CheckBox } from '../../kit/choice'
import { Confirm } from '../../kit/dialog'
import { MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, type RemoteError } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { PickRev } from '../review/more_menu'
import { tellDone } from '../review/steps'
import { NameDialog } from './dialogs'

type Asked = { kind: 'branch' | 'tag' | 'compare' | 'checkout' | 'hard'; commit: Commit }

/** What can be done with a commit in a checkout: the items of its menu, and the questions they lead to. */
export function useCommitMenu(at: Checkout, branch: string | null, compare: (from: string, to: string) => void): [items: (commit: Commit) => ReactNode, dialog: ReactNode] {
  const [asked, setAsked] = useState<Asked | null>(null)
  const [go, setGo] = useState(true)
  const close = (): void => setAsked(null)

  /** What git refuses is said with its words; what waits for conflicts to be resolved leads there. */
  const during = async (work: () => Promise<boolean>, done: string): Promise<void> => {
    const show = [{ label: t('forge.show_changes'), run: () => goTo({ place: 'git', view: 'changes', item: at.cwd }, at.root) }]
    try {
      if (await work()) toast({ title: done, tone: 'ok' })
      else toast({ title: t('review.update_stopped'), detail: t('forge.stopped_hint'), stay: 12_000, actions: show })
    } catch (error) {
      toast({ title: t('review.step_failed'), detail: (error as RemoteError).message, tone: 'err', stay: 10_000, actions: show })
    }
  }
  const reset = async ({ hash }: Commit, mode: ResetMode): Promise<void> => {
    try {
      tellDone(t('forge.moved_to', { name: branch ?? 'HEAD', hash: hash.slice(0, 7) }), await api.git.reset(at, hash, mode))
    } catch (error) {
      toast({ title: t('review.step_failed'), detail: (error as RemoteError).message, tone: 'err', stay: 10_000 })
    }
  }
  const items = (commit: Commit): ReactNode => {
    const { hash } = commit
    return (
      <>
        <MenuItem icon="git-branch" onClick={() => setAsked({ kind: 'branch', commit })}>{t('forge.new_branch_here')}</MenuItem>
        <MenuItem icon="flag" onClick={() => setAsked({ kind: 'tag', commit })}>{t('forge.new_tag_here')}</MenuItem>
        <MenuItem icon="arrow-right" onClick={() => setAsked({ kind: 'checkout', commit })}>{t('graph.checkout')}</MenuItem>
        <MenuLine />
        <MenuItem icon="copy" onClick={() => void during(() => api.git.cherryPick(at, hash), t('graph.cherry_picked'))}>{t('forge.cherry_pick_onto', { name: branch ?? 'HEAD' })}</MenuItem>
        <MenuItem icon="undo-2" onClick={() => void during(() => api.git.revert(at, hash), t('graph.reverted'))}>{t('graph.revert')}</MenuItem>
        <SubMenu icon="arrow-down" label={t('forge.move_here', { name: branch ?? 'HEAD' })}>
          <MenuItem onClick={() => void reset(commit, 'mixed')}>{t('forge.reset_mixed')}</MenuItem>
          <MenuItem onClick={() => void reset(commit, 'soft')}>{t('forge.reset_soft')}</MenuItem>
          <MenuItem danger onClick={() => setAsked({ kind: 'hard', commit })}>{t('forge.reset_hard')}</MenuItem>
        </SubMenu>
        <MenuLine />
        <MenuItem icon="git-compare" onClick={() => setAsked({ kind: 'compare', commit })}>{t('forge.compare_with')}</MenuItem>
        <MenuItem icon="clipboard-copy" onClick={() => void navigator.clipboard.writeText(hash)}>{t('git.copy_hash')}</MenuItem>
      </>
    )
  }
  const short = asked?.commit.hash.slice(0, 7) ?? ''
  const dialog = asked?.kind === 'branch' ? (
    <NameDialog title={t('forge.new_branch_at', { hash: short })} label={t('forge.branch_name')} action={t('forge.make_branch')} onClose={close} run={(name) => api.git.newBranch(at, name, asked.commit.hash, go)}>
      <CheckBox on={go} onChange={setGo}>{t('forge.switch_after')}</CheckBox>
    </NameDialog>
  ) : asked?.kind === 'tag' ? <NameDialog title={t('forge.new_tag_at', { hash: short })} label={t('forge.tag_name')} action={t('forge.make_tag')} onClose={close} run={(name) => api.git.newTag(at, name, asked.commit.hash, '')} />
    : asked?.kind === 'compare' ? <PickRev at={at} onClose={close} onPick={(rev) => (compare(rev, asked.commit.hash), close())} />
    : asked?.kind === 'checkout' ? <Confirm title={t('graph.checkout_title', { hash: short })} text={t('graph.checkout_body')} action={t('graph.checkout')} onClose={close} onConfirm={async () => void (await api.git.checkout(at, asked.commit.hash))} />
    : asked?.kind === 'hard' ? <Confirm danger title={t('forge.hard_title', { name: branch ?? 'HEAD', hash: short })} text={t('forge.hard_text')} action={t('forge.reset_hard')} onClose={close} onConfirm={() => reset(asked.commit, 'hard')} />
    : null
  return [items, dialog]
}
