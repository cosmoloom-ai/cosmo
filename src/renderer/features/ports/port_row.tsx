import type { PortRow as Row } from '../../../shared/ports'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Cut } from '../../kit/text'
import { t } from '../../lib/i18n'
import { OwnerMark, showOwner, titleOf } from '../programs/programs'
import { PortLine } from './port_line'
import styles from './ports.module.css'

const lastPart = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
export const programOf = ({ program }: Row): string => program || t('ports.unknown_program')

/** A program of this computer that listens, and who started it. */
export function PortRow({ row, busy, onStop }: { row: Row; busy: boolean; onStop: (row: Row) => void }) {
  const stops = row.pid !== null && !row.own
  return (
    <PortLine
      port={row.port} busy={busy} what={<span className={styles.program}><Cut>{programOf(row)}</Cut>{row.runtime && <small>{row.runtime}</small>}</span>} detail={<Origin row={row} />}
      mark={row.open && <span className={styles.open} role="img" aria-label={t('ports.reachable')} data-tip={t('ports.reachable')}><Icon name="globe" size={14} /></span>}
    >
      {stops && <IconButton icon="square-stop" tip={t('ports.stop')} disabled={busy} onClick={() => onStop(row)} />}
    </PortLine>
  )
}

function Origin({ row: { owner, left, own, folder, tree } }: { row: Row }) {
  if (own) return t('ports.cosmo')
  if (!owner) return folder && <Cut>{folder}</Cut>
  // A terminal that is closed cannot be shown any more.
  if (left && owner.kind === 'terminal') return <><Icon name="circle-alert" size={12} /><Cut>{owner.title || owner.n !== null ? t('ports.left_terminal', { title: titleOf(owner) }) : t('ports.left_closed')}</Cut></>
  return (
    <>
      <button type="button" className={styles.owner} onClick={() => showOwner(owner)}>
        {left ? <Icon name="circle-alert" size={12} /> : <OwnerMark owner={owner} />}
        <Cut>{left ? t('ports.left_session', { title: titleOf(owner) }) : titleOf(owner)}</Cut>
      </button>
      {tree && <Cut>{t('ports.in_tree', { tree: lastPart(tree) })}</Cut>}
    </>
  )
}
