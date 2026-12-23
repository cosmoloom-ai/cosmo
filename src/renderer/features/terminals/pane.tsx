import { type PointerEvent, type ReactNode, useState } from 'react'
import { FLOATING, type TerminalKey } from '../../../shared/terminals'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuTitle } from '../../kit/menu'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { ALONE } from '../../lib/alone'
import { Elsewhere } from '../pop_outs/elsewhere'
import { usePopOut } from '../pop_outs/pop_outs'
import { SessionPane } from './session_terminal'
import type { Dragged } from './drag'
import type { Leaf } from './leaves'
import { NameField } from './name_field'
import styles from './page.module.css'
import { usePicturesOf } from './pictures'
import { TerminalScreen } from './terminal'

export interface PaneActions {
  onFocus: () => void
  onClose: () => void
  onZoom: () => void
  onRename: (name: string | null) => void
  onDrag?: (event: PointerEvent<HTMLElement>, id: string, label: string, what: Dragged) => void
}

interface PaneProps extends PaneActions {
  root: string
  leaf: Leaf
  /** It has the keyboard, or gets it: the number changes when it is to have it again. 0: another pane is active. */
  focus: number
  /** Others are beside it: it has a head, and those without the keyboard are veiled. */
  split: boolean
  zoomed: boolean
  veil: boolean
  renaming: boolean
  menu: ReactNode
}

/** A terminal or a session's terminal in its place, with a head when there are several. */
export function PaneView({ root, leaf, focus, split, zoomed, veil, renaming, menu, onFocus, onClose, onZoom, onRename, onDrag }: PaneProps) {
  const at: TerminalKey = { root, id: leaf.id }
  const isOut = usePopOut(root, { place: 'terminals', shell: leaf.id }) !== undefined && !ALONE
  const label = leaf.shell ? t('term.pane_label', { name: leaf.name, folder: leaf.shell.folder }) : leaf.name
  return (
    <>
      {(split || zoomed) && (
        <header
          className={styles.paneHead} data-active={focus > 0 || undefined} onPointerDown={(event) => onDrag?.(event, leaf.id, leaf.name, 'pane')}
          onDoubleClick={(event) => { if (!(event.target as Element).closest('button, input')) onZoom() }}
        >
          <LeafIcon leaf={leaf} />
          {renaming ? <NameField value={leaf.shell?.name ?? leaf.name} label={t('term.rename_placeholder')} onDone={onRename} /> : <span className="cut">{leaf.name}</span>}
          {leaf.detail && <span className={`${styles.detail} cut`}>{leaf.detail}</span>}
          <span className="grow" />
          <Pictures at={at} />
          <IconButton icon={zoomed ? 'minimize-2' : 'maximize-2'} size={22} iconSize={12} tip={t(zoomed ? 'term.unzoom' : 'term.zoom')} onClick={onZoom} />
          <IconButton icon="x" size={22} iconSize={12} tip={t('term.close_pane')} onClick={onClose} />
        </header>
      )}
      {isOut ? <Elsewhere root={root} page={{ place: 'terminals', shell: leaf.id }} head={false} /> : leaf.work || !leaf.shell
        ? <SessionPane session={{ root, id: leaf.work?.id ?? leaf.id.replace(/^run:/, '') }} focus={focus} name={label} onFocus={onFocus} menu={menu} />
        : leaf.shell.status === 'failed'
          ? <Failed at={at} error={leaf.shell.error} onClose={onClose} />
          : <TerminalScreen at={at} name={label} focus={focus} agent={leaf.agent !== null} onFocus={onFocus} waiting={t('term.starting')} menu={menu} />}
      {split && veil && focus === 0 && <div className={styles.veil} />}
      {split && focus > 0 && <div className={styles.frame} />}
    </>
  )
}

/** What a pane is, and how its agent does. */
export function LeafIcon({ leaf: { agent, shell } }: { leaf: Leaf }) {
  if (!agent) return <Icon name={shell?.temp ? 'file-pen' : 'terminal'} size={13} />
  return <span className={styles.glyph} data-tip={agent.message ?? undefined}><AgentGlyph agent={agent.kind ?? agent.label} name={agent.label} size={14} /><StatusDot status={agent.status} /></span>
}

/** The pictures the user gave to a terminal: a click shows one. */
export function Pictures({ at }: { at: TerminalKey }) {
  const pictures = usePicturesOf(`${at.root} ${at.id}`)
  if (!pictures.length) return null
  return (
    <Menu align="end" trigger={<button type="button" className={styles.pictures} data-tip={t('term.pictures')}><Icon name="image" size={12} />{pictures.length}</button>}>
      <MenuTitle>{t('term.pictures')}</MenuTitle>
      {pictures.toReversed().map((file) => <MenuItem key={file} icon="image" onClick={() => void attempt(() => api.terminals.openPicture(file))}>{file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)}</MenuItem>)}
    </Menu>
  )
}

function Failed({ at, error, onClose }: { at: TerminalKey; error: string | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const again = async (): Promise<void> => {
    setBusy(true)
    await attempt(() => api.terminals.retry(at.root, at.id))
    setBusy(false)
  }
  return (
    <div className={styles.failed} role="alert">
      <Icon name="circle-x" size={20} color="var(--err)" />
      <strong>{t('term.failed')}</strong>
      {error && <p>{error}</p>}
      <div className="row gap8"><Button kind="primary" disabled={busy} onClick={again}>{t('term.retry')}</Button><Button onClick={onClose}>{t(at.root === FLOATING ? 'common.close' : 'term.close')}</Button></div>
    </div>
  )
}
