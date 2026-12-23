import { type ReactNode, useState } from 'react'
import type { PortRow as Row } from '../../../shared/ports'
import type { OverlayProps } from '../../app/overlays'
import { IconButton } from '../../kit/button'
import { Confirm, Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Fold } from '../../kit/fold'
import { Icon } from '../../kit/icon'
import { Empty, Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { ForwardDialog } from '../machines/forward_dialog'
import { ForwardRow } from '../machines/forward_row'
import { moveThroughRows } from '../programs/programs'
import frame from '../programs/programs.module.css'
import { useWorkspaceName, useWorkspaces } from '../workspaces/workspaces'
import { PortRow, programOf } from './port_row'
import styles from './ports.module.css'

/** With fewer there is nothing to search for. */
const MANY = 8

/** What listens on this computer: the projects' own servers first, then what leads to other machines, then the rest. */
export default function Ports({ onClose }: OverlayProps<'ports'>) {
  const list = useLive(live.ports.list, 'all')
  const machines = useLive(live.machines.list, { reach: false }) ?? []
  const [search, setSearch] = useState('')
  const [all, setAll] = useState(false)
  const [asking, setAsking] = useState<Row | null>(null)
  const [forwarding, setForwarding] = useState(false)
  const [busy, setBusy] = useState<readonly string[]>([])

  const stop = async (row: Row, force = false): Promise<void> => {
    setBusy((now) => [...now, row.key])
    const gone = await attempt(() => api.ports.stop(row.key, force))
    setBusy((now) => now.filter((key) => key !== row.key))
    const names = { program: programOf(row), port: row.port }
    if (gone) toast({ title: t('ports.stopped', names), tone: 'ok' })
    else if (gone === false) toast({ title: t('ports.still', names), detail: t('ports.still_hint', names), tone: 'err', actions: [{ label: t('ports.force'), run: () => void stop(row, true) }] })
  }
  const askToStop = (row: Row): void => (row.owner ? void stop(row) : setAsking(row))

  const words = search.trim().toLocaleLowerCase()
  const fits = (...texts: (string | number | null | undefined)[]): boolean => !words || texts.some((text) => String(text ?? '').toLocaleLowerCase().includes(words))
  const rows = (list?.rows ?? []).filter((row) => fits(row.port, programOf(row), row.runtime, row.folder, row.owner?.title))
  const mine = Map.groupBy(rows.filter(({ root }) => root !== null), ({ root }) => root!)
  const others = rows.filter(({ root }) => root === null)
  const reachable = machines.filter(({ on }) => on)
  const forwards = reachable.flatMap((machine) => machine.forwards.map((forward) => ({ machine, forward }))).filter(({ machine, forward }) => fits(forward.local, forward.remote, machine.name))
  const alone = mine.size === 0 && forwards.length === 0
  const open = all || words !== ''
  const row = (one: Row): ReactNode => <PortRow key={one.key} row={one} busy={busy.includes(one.key)} onStop={askToStop} />

  return (
    <Dialog name={t('ports.title')} width={680} top={96} onClose={onClose}>
      <div className={frame.frame} data-testid="ports" onKeyDown={moveThroughRows}>
        <header>
          <h2>{t('ports.title')}</h2>
          <span className="grow" />
          {(list?.rows.length ?? 0) > MANY && <Field small icon="search" className={styles.search} value={search} onChange={setSearch} onEscape={search ? () => setSearch('') : undefined} placeholder={t('ports.search')} aria-label={t('ports.search')} />}
          {reachable.length > 0 && <IconButton icon="plus" tip={`${t('ports.forward')}…`} onClick={() => setForwarding(true)} />}
          <IconButton icon="refresh-cw" tip={t('ports.refresh')} onClick={() => attempt(() => api.ports.lookAgain())} />
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </header>
        <div className={frame.scroll}>
          {list?.error && <div className={styles.note}><Note tone="err">{t('ports.failed', { why: list.error })}</Note></div>}
          {[...mine].map(([root, own]) => <Group key={root} title={<ProjectName root={root} />}>{own.map(row)}</Group>)}
          {forwards.length > 0 && <Group title={t('ports.machines')}>{forwards.map(({ machine, forward }) => <ForwardRow key={forward.local} machine={machine} forward={forward} />)}</Group>}
          {list && !list.error && alone && (words
            ? others.length === 0 && <div className={styles.none}><Empty icon="search" title={t('ports.not_found')} /></div>
            : <div className={styles.none}><Empty icon="plug" title={t('ports.none')} hint={t('ports.none_hint')} /></div>)}
          {others.length > 0 && (
            <section className={frame.group}>
              <button type="button" className={styles.others} aria-expanded={open} onClick={() => setAll(!all)}><Icon name="chevron-right" size={12} />{t('ports.others')}<span className="dim">{others.length}</span></button>
              <Fold open={open}><ul>{others.map(row)}</ul></Fold>
            </section>
          )}
        </div>
      </div>
      {asking && <Confirm danger title={t('ports.stop_ask', { program: programOf(asking) })} text={t('ports.stop_text', { port: asking.port })} action={t('ports.stop')} onConfirm={() => void stop(asking)} onClose={() => setAsking(null)} />}
      {forwarding && <ForwardDialog machines={reachable} onClose={() => setForwarding(false)} />}
    </Dialog>
  )
}

const Group = ({ title, children }: { title: ReactNode; children: ReactNode }) => <section className={frame.group}><header><h3>{title}</h3></header><ul>{children}</ul></section>

function ProjectName({ root }: { root: string }) {
  const known = useWorkspaces()?.open.find((one) => one.root === root)
  return useWorkspaceName(known ?? { root, name: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root })
}
