import { type ReactNode, useState } from 'react'
import type { Work } from '../../../shared/work'
import { Confirm, Dialog } from '../../kit/dialog'
import { Button } from '../../kit/button'
import { Field } from '../../kit/field'
import { MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { takeDraft } from '../chat/drafts'
import { PopOutItem } from '../pop_outs/elsewhere'
import { FolderItems } from '../worktrees/folder_items'
import { PinItem, setKept } from './pin_item'
import { openWork } from './work'

/** What can be done with a session, for the menus of its row and of its page. `ask` opens one of the questions below. */
export function WorkMenu({ work, ask, open }: { work: Work; ask: (question: WorkQuestion) => void; open?: boolean }) {
  return (
    <>
      {open && <MenuItem icon="arrow-right" onClick={() => openWork(work)}>{t('work.open')}</MenuItem>}
      <PopOutItem root={work.root} page={{ place: 'task', run: work.id }} />
      <MenuItem icon="pencil" onClick={() => ask({ kind: 'rename', work })}>{t('work.rename')}</MenuItem>
      <PinItem id={work.id} />
      {work.branch && <MenuItem icon="git-branch" onClick={() => void navigator.clipboard.writeText(work.branch!)}>{t('work.copy_branch')}</MenuItem>}
      <SubMenu icon="folder" label={t('work.folder')}><FolderItems root={work.root} folder={work.cwd} /></SubMenu>
      <MenuLine />
      {work.live
        ? <MenuItem icon="square" onClick={() => void attempt(() => api.sessions.stop(work))}>{t('work.stop')}</MenuItem>
        : <MenuItem icon="rotate-ccw" onClick={() => void attempt(() => api.sessions.restart(work))}>{t('work.restart')}</MenuItem>}
      <MenuItem icon="trash" danger onClick={() => ask({ kind: 'remove', work })}>{t('work.remove')}</MenuItem>
    </>
  )
}

export interface WorkQuestion {
  kind: 'rename' | 'remove'
  work: Work
}

/** The question a menu asked, if there is one: draw `question`, give `ask` to `WorkMenu`. */
export function useWorkQuestion(): { question: ReactNode; ask: (question: WorkQuestion) => void } {
  const [asked, ask] = useState<WorkQuestion | null>(null)
  const close = (): void => ask(null)
  if (!asked) return { question: null, ask }
  const { kind, work } = asked
  const question = kind === 'rename'
    ? <Rename work={work} onClose={close} />
    : <Confirm title={t('work.remove_title', { name: work.title })} text={t(work.live ? 'work.remove_live' : 'work.remove_text')} action={t('common.remove')} danger onClose={close} onConfirm={async () => void (await attempt(() => api.sessions.remove(work).then(() => forget(work))))} />
  return { question, ask }
}

function forget(work: Work): void {
  takeDraft(work)
  setKept('pinned_runs', work.id, false)
  setKept('folded', work.id, false)
}

function Rename({ work, onClose }: { work: Work; onClose: () => void }) {
  const [title, setTitle] = useState(work.title)
  const save = (): void => {
    if (title.trim()) void attempt(() => api.sessions.rename(work, title.trim()))
    onClose()
  }
  return (
    <Dialog title={t('work.rename_title')} width={420} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!title.trim()} onClick={save}>{t('common.save')}</Button></>}>
      <Field autoFocus value={title} onChange={setTitle} onEnter={save} aria-label={t('work.rename_title')} onFocus={(event) => event.target.select()} />
    </Dialog>
  )
}
