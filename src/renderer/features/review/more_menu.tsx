import { useEffect, useMemo, useState } from 'react'
import type { HeadInfo } from '../../../shared/git'
import type { Changes, ChangesKey, Checkout, StepKind } from '../../../shared/review'
import { Button, IconButton } from '../../kit/button'
import { Confirm, Dialog } from '../../kit/dialog'
import { Field, TextArea } from '../../kit/field'
import type { IconName } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { VirtualList } from '../../kit/list'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { counted, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { DiffOptions } from '../diff/diff_view'
import { STEP_TOAST, stepLabel, type Steps, tellDone } from './steps'

/** What the changes are compared with instead of their usual parts. */
export interface Against {
  rev: string
  name: string
}

const ICONS: Partial<Record<StepKind, IconName>> = { push: 'arrow-up', publish: 'arrow-up', pull: 'arrow-down', sync: 'refresh-cw', open_pr: 'git-pull-request', merge_pr: 'git-pull-request', merge: 'git-merge', update: 'arrow-down' }

interface MoreMenuProps {
  at: Checkout
  run: string | null
  changes: Changes | undefined
  steps: Steps
  against: Against | null
  setAgainst: (against: Against | null) => void
}

/** All that is not the next step. */
export function MoreMenu({ at, run, changes, steps, against, setAgainst }: MoreMenuProps) {
  const { authors, folders } = usePrefs((prefs) => prefs.diff)
  const [asked, setAsked] = useState<'amend' | 'against' | 'give_up' | null>(null)
  const close = (): void => setAsked(null)
  const key: ChangesKey = { ...at, run, against: against?.rev ?? null }
  const hasOpen = changes?.rows.some(({ part }) => part !== 'committed') ?? false

  const stash = async (): Promise<void> => {
    // Named after what is in it: git would name it after the last commit.
    const files = [...new Set(changes?.rows.filter(({ part }) => part !== 'committed').map(({ path }) => path.slice(path.lastIndexOf('/') + 1)))]
    const put = await attempt(() => api.git.stash(at, files.length > 1 ? `${files[0]} +${files.length - 1}` : (files[0] ?? '')))
    if (put) toast({ title: t('review.stashed'), tone: 'ok', actions: [{ label: t('review.stashes'), run: () => goTo({ place: 'git', view: 'changes' }, at.root) }] })
  }
  const sinceLast = async (): Promise<void> => {
    const rev = await attempt(() => api.review.lastCheckpoint(at, run!))
    if (rev) setAgainst({ rev, name: t('review.last_message') })
    else if (rev === null) toast({ title: t('review.no_checkpoint') })
  }
  const exportAuthors = async (): Promise<void> => {
    const json = await attempt(() => api.review.exportAuthors(key))
    if (json === undefined) return
    const { length } = (JSON.parse(json) as { files: unknown[] }).files
    if (!length) return void toast({ title: t('diff.ai_none') })
    await navigator.clipboard.writeText(json)
    toast({ title: counted('diff.ai_exported', length), tone: 'ok' })
  }
  return (
    <>
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
        {changes?.more.map((kind) => <MenuItem key={kind} icon={ICONS[kind]} disabled={steps.busy !== null} onClick={() => steps.act(kind)}>{stepLabel({ kind, n: countOf(kind, changes), into: changes.base ?? null, waits: null }, changes)}</MenuItem>)}
        {changes?.paused && <MenuItem icon="x" danger onClick={() => setAsked('give_up')}>{t('review.give_up', { op: t(`review.op_${changes.paused}`) })}</MenuItem>}
        <MenuItem icon="refresh-cw" onClick={() => void attempt(() => api.git.sync(at, 'fetch'))}>{t('sc.fetch')}</MenuItem>
        {!changes?.paused && <MenuItem icon="pencil" onClick={() => setAsked('amend')}>{t('review.amend')}</MenuItem>}
        {hasOpen && !changes?.paused && <MenuItem icon="archive" onClick={() => void stash()}>{t('review.stash')}</MenuItem>}
        <MenuLine />
        <SubMenu icon="git-compare" label={t('review.compare')}>
          <MenuItem checked={against === null} onClick={() => setAgainst(null)}>{t('review.compare_usual')}</MenuItem>
          {run !== null && <MenuItem onClick={() => void sinceLast()}>{t('review.last_message')}</MenuItem>}
          <MenuItem onClick={() => setAsked('against')}>{t('review.compare_other')}</MenuItem>
        </SubMenu>
        <SubMenu icon="sliders-horizontal" label={t('diff.options')}>
          <MenuItem checked={folders} keepOpen onClick={() => void setPrefs({ diff: { folders: !folders } })}>{t('review.by_folder')}</MenuItem>
          <DiffOptions />
          <MenuItem checked={authors} keepOpen onClick={() => void setPrefs({ diff: { authors: !authors } })}>{t('review.show_authors')}</MenuItem>
          <MenuLine />
          <MenuItem icon="clipboard-copy" onClick={() => void exportAuthors()}>{t('diff.export_ai')}</MenuItem>
        </SubMenu>
        <MenuItem icon="wand-sparkles" onClick={() => openOverlay('recipes')}>{t('recipe.open')}</MenuItem>
        <MenuItem icon="git-branch" onClick={() => goTo({ place: 'git', view: 'history' }, at.root)}>{t('review.open_git')}</MenuItem>
      </Menu>
      {asked === 'amend' && <Amend at={at} onClose={close} />}
      {asked === 'against' && <PickRev at={at} onClose={close} onPick={(name) => (setAgainst({ rev: name, name }), close())} />}
      {asked === 'give_up' && changes?.paused && (
        <Confirm danger title={t('review.give_up_title', { op: t(`review.op_${changes.paused}`) })} text={t('review.give_up_text')} action={t('review.give_up', { op: t(`review.op_${changes.paused}`) })} onClose={close} onConfirm={() => api.git.giveUp(at)} />
      )}
    </>
  )
}

const countOf = (kind: StepKind, { upstream, pull }: Changes): number => (kind === 'pull' ? upstream?.behind : kind === 'merge_pr' ? pull?.number : upstream?.ahead) ?? 0

/** Changes the last commit: its message, and what is staged goes into it. */
function Amend({ at, onClose }: { at: Checkout; onClose: () => void }) {
  const [head, setHead] = useState<HeadInfo | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { root, cwd } = at
  useEffect(() => void api.git.head({ root, cwd }).then((found) => (setHead(found), setMessage(found.message.trim())), (reason: Error) => setError(reason.message)), [root, cwd])
  const save = async (): Promise<void> => {
    try {
      tellDone(t('review.amended'), await api.git.amend(at, message), { id: STEP_TOAST })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  // It opens with the message in it, so nothing is typed into a field that is still to be filled.
  if (!head && !error) return null
  return (
    <Dialog keep title={t('review.amend_title')} width={520} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!head || !message.trim()} onClick={() => void save()}>{t('review.amend_do')}</Button></>}>
      <div className="col gap12">
        {error && <Note tone="err">{error}</Note>}
        <TextArea autoFocus rows={4} value={message} onChange={setMessage} aria-label={t('sc.message_placeholder')} />
        <p className="dim">{t(head?.pushed ? 'review.amend_pushed' : 'review.amend_hint')}</p>
      </div>
    </Dialog>
  )
}

const ROW = 32

/** A branch, a tag or a commit, found by a part of its name. */
export function PickRev({ at, onPick, onClose }: { at: Checkout; onPick: (rev: string) => void; onClose: () => void }) {
  const [names, setNames] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [row, setRow] = useState(0)
  const { root, cwd } = at
  useEffect(() => void api.git.names({ root, cwd }).then(setNames, () => {}), [root, cwd])
  const text = query.trim()
  const shown = useMemo(() => {
    const found = names.filter((name) => name.toLowerCase().includes(text.toLowerCase()))
    // Anything else git may know: a hash, `HEAD~3`.
    return text && !names.includes(text) && /^[\w./@^~{}-]+$/.test(text) ? [...found, text] : found
  }, [names, text])
  const at_row = Math.min(row, shown.length - 1)
  return (
    <Dialog title={t('review.compare')} width={440} onClose={onClose}>
      <div className="col gap8">
        <Field
          autoFocus icon="search" value={query} onChange={(next) => (setQuery(next), setRow(0))} placeholder={t('review.compare_other')} aria-label={t('review.compare_other')} onEnter={() => shown[at_row] && onPick(shown[at_row])}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            setRow(Math.max(0, Math.min(shown.length - 1, at_row + (event.key === 'ArrowDown' ? 1 : -1))))
          }}
        />
        <div style={{ height: Math.min(9, Math.max(1, shown.length)) * ROW }}>
          <VirtualList items={shown} keyOf={(name) => name} rowHeight={ROW} active={at_row} role="listbox">
            {(name, i) => <MenuItem checked={i === at_row ? true : undefined} onClick={() => onPick(name)}>{name}</MenuItem>}
          </VirtualList>
        </div>
      </div>
    </Dialog>
  )
}
