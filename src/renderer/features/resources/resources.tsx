import { type ReactNode, useState } from 'react'
import type { ProgramUse, Use, WorkspaceUse } from '../../../shared/resources'
import { FLOATING } from '../../../shared/terminals'
import type { OverlayProps } from '../../app/overlays'
import { Button, IconButton } from '../../kit/button'
import { Confirm, Dialog } from '../../kit/dialog'
import { Menu, MenuItem } from '../../kit/menu'
import { Cut, Empty } from '../../kit/text'
import { Busy } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { percent } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { moveThroughRows, titleOf } from '../programs/programs'
import frame from '../programs/programs.module.css'
import { closePanes } from '../terminals/actions'
import { useWorkspaceName, useWorkspaces } from '../workspaces/workspaces'
import { ProgramRow } from './program_row'
import styles from './resources.module.css'
import { memorySize } from './size'
import { Trend } from './trend'

/** The top of a chart is a round number, so that it does not move with every value. */
const topOf = (most: number, steps: readonly number[]): number => steps.find((step) => most <= step * 0.95) ?? steps.at(-1)!
const SHARES = [0.05, 0.1, 0.25, 0.5, 1]
const SIZES = [0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512].map((n) => n * 2 ** 30)

/** What Cosmo and all it runs take of the computer, and ending what is not needed. */
export default function Resources({ onClose }: OverlayProps<'resources'>) {
  const now = useLive(live.resources.now, 'all')
  const [asking, setAsking] = useState<ProgramUse | 'all' | null>(null)
  const programs = now?.workspaces.flatMap((workspace) => workspace.programs) ?? []
  const idle = programs.filter(({ sleeps, shown }) => sleeps && !shown).length
  const known = now !== undefined && now.history.length > 0

  const sleep = ({ owner }: ProgramUse): void => void attempt(async () => {
    const title = titleOf(owner)
    if (await api.resources.sleep({ root: owner.root, id: owner.id })) toast({ title: t('resources.slept', { title }), tone: 'ok' })
    else toast({ title: t('resources.cannot_sleep', { title }) })
  })
  const sleepAll = (): void => void attempt(async () => toast({ title: t('resources.slept_all', { n: await api.resources.sleepAll() }), detail: t('resources.slept_all_hint'), tone: 'ok' }))
  const stop = async ({ owner }: ProgramUse): Promise<void> => {
    await api.sessions.stop({ root: owner.root, id: owner.id })
    toast({ title: t('resources.stopped', { title: titleOf(owner) }), tone: 'ok' })
  }
  const endAll = async (): Promise<void> => {
    await api.resources.endAll()
    toast({ title: t('resources.ended_all'), tone: 'ok' })
  }
  const top = topOf(Math.max(0, ...programs.flatMap(({ history }) => history)), SHARES)
  const row = (program: ProgramUse): ReactNode => <ProgramRow key={`${program.owner.root} ${program.owner.id}`} program={program} top={top} onSleep={sleep} onStop={setAsking} onClose={({ owner }) => void closePanes(owner.root, [owner.id])} />

  return (
    <Dialog name={t('resources.title')} width={760} top={72} onClose={onClose} onKeys={moveThroughRows}>
      <div className={frame.frame} data-testid="resources">
        <header>
          <h2>{t('resources.title')}</h2>
          <Cut className={styles.about}>{t('resources.what')}</Cut>
          {idle > 0 && <Button small icon="moon-star" onClick={sleepAll}>{t('resources.sleep_all', { n: idle })}</Button>}
          {programs.length > 0 && <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('resources.more')} />}><MenuItem danger icon="square-stop" onClick={() => setAsking('all')}>{t('resources.end_all')}…</MenuItem></Menu>}
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </header>
        {now === undefined ? <div className={styles.reading}><Busy>{t('resources.reading')}</Busy></div> : (
          <>
            <div className={styles.trends}>
              <Trend label={t('resources.processor')} values={now.history.map(({ cpu }) => cpu)} now={known ? percent(now.all.cpu) : '–'} top={topOf(Math.max(...now.history.map(({ cpu }) => cpu), 0), SHARES)} format={percent} foot={t('resources.whole_processor', { percent: known ? percent(now.computer.cpu) : '–' })} />
              <Trend label={t('resources.memory')} values={now.history.map(({ memory }) => memory)} now={memorySize(now.all.memory)} top={topOf(Math.max(...now.history.map(({ memory }) => memory), now.all.memory), SIZES)} format={memorySize} foot={t('resources.whole_memory', { used: memorySize(now.computer.memory), total: memorySize(now.computer.total) })} />
            </div>
            <div className={frame.scroll}>
              <div className={styles.columns} aria-hidden><span>{t('resources.processor')}</span><span>{t('resources.memory')}</span><i /></div>
              {now.workspaces.map((workspace) => <Workspace key={workspace.root} workspace={workspace} known={known}>{workspace.programs.map(row)}</Workspace>)}
              {programs.length === 0 && <div className={styles.none}><Empty icon="cpu" title={t('resources.none')} hint={t('resources.none_hint')} /></div>}
              <div className={`${styles.row} ${styles.itself}`}><span className={styles.name}>{t('resources.cosmo')}</span><Numbers use={now.app} known={known} /><span className={styles.act} /></div>
            </div>
          </>
        )}
      </div>
      {asking === 'all' && <Confirm danger title={t('resources.end_all_ask')} text={t('resources.end_all_text')} action={t('resources.end_all')} onConfirm={endAll} onClose={() => setAsking(null)} />}
      {asking && asking !== 'all' && <Confirm danger title={t('resources.stop_ask', { title: titleOf(asking.owner) })} text={t('resources.stop_text')} action={t('resources.stop')} onConfirm={() => stop(asking)} onClose={() => setAsking(null)} />}
    </Dialog>
  )
}

const Numbers = ({ use, known }: { use: Use; known: boolean }) => <><span className={styles.cpu}>{known ? percent(use.cpu) : '–'}</span><span className={styles.memory}>{memorySize(use.memory)}</span></>

function Workspace({ workspace, known, children }: { workspace: WorkspaceUse; known: boolean; children: ReactNode }) {
  const { root } = workspace
  const open = useWorkspaces()?.open.find((one) => one.root === root)
  const name = useWorkspaceName(open ?? { root, name: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root })
  return <section className={styles.group}><header><h3>{root === FLOATING ? t('resources.floating') : name}</h3>{workspace.programs.length > 1 && <><Numbers use={workspace} known={known} /><i /></>}</header><ul>{children}</ul></section>
}
