import { useEffect, useMemo, useRef, useState } from 'react'
import type { Device, ScreenInfo, ScreenJob, ScreenNote, ScreensState } from '../../../../shared/screens'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Icon } from '../../../kit/icon'
import { Leaving } from '../../../kit/leave'
import { Menu, MenuItem, MenuLine, Select } from '../../../kit/menu'
import { Empty } from '../../../kit/text'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { planStep } from '../ask'
import type { ViewProps } from '../plan'
import shared from '../plan.module.css'
import { AskBar, DEVICE_ICONS } from './ask_bar'
import { type CanvasCalls, type CanvasExtra, CanvasFrame, type FromCanvas } from './canvas_frame'
import { Details } from './details'
import styles from './screens.module.css'

const NO_JOBS: readonly ScreenJob[] = []
const NO_NOTES: readonly ScreenNote[] = []
const NOTHING: Record<string, ScreenNote[]> = {}
const USUAL = ''

export const showScreen = (name: string | undefined): void => goTo({ place: 'plan', view: 'screens', item: name })

/** The screens of the app that is being designed: all of them live on a canvas, or one as it will be used. */
export function Screens({ root, item, head }: ViewProps) {
  const state = useLive(live.screens.state, root)
  if (!state) return <PageHead>{head}</PageHead>
  return <Canvas key={state.page} root={root} state={state} item={item} head={head} />
}

function Canvas({ root, state, item, head }: ViewProps & { state: ScreensState }) {
  const jobs = useLive(live.screens.jobs, root) ?? NO_JOBS
  const notes = useLive(live.screens.notes, root) ?? NOTHING
  const canvas = useRef<CanvasCalls>(null)
  const [ready, setReady] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [device, setDevice] = useState<Device | null>(null)
  const [look, setLook] = useState(USUAL)
  const [hot, setHot] = useState(false)
  const [picking, setPicking] = useState(false)
  const [details, setDetails] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  /** Where a note is being written. */
  const [spot, setSpot] = useState<{ x: number; y: number; on: string } | null>(null)
  const find = (name: string | null | undefined): ScreenInfo | null => state.screens.find((screen) => screen.name === name) ?? null
  const open = find(item)
  const about = open ?? find(selected)
  const mine = open ? (notes[open.name] ?? NO_NOTES) : NO_NOTES
  const fresh = (about ? (notes[about.name] ?? NO_NOTES) : NO_NOTES).filter(({ sent }) => sent === null).map(({ id }) => id)

  useEffect(() => {
    if (item && !open) showScreen(undefined)
  }, [item, open])
  // Another screen starts as it usually looks.
  const [shown, setShown] = useState(open?.name)
  if (shown !== open?.name) {
    setShown(open?.name)
    setLook(USUAL)
    setSpot(null)
    setNote(null)
    setPicking(false)
  }
  useEffect(() => {
    if (!ready) return
    if (open) canvas.current?.call('show', { name: open.name, device, state: look, hot, picking })
    else canvas.current?.call('fullscreen', null)
  }, [ready, open?.name, device, look, hot, picking])

  const extra = useMemo<CanvasExtra>(() => ({
    selected, note,
    busy: jobs.filter((job) => job.state === 'working' && job.does === 'change' && job.screen).map(({ screen }) => screen!),
    pending: jobs.filter((job) => job.state !== 'failed' && job.does !== 'change').map((job) => {
      const { w, h } = state.devices.find(({ id }) => id === job.device)!
      return { key: job.id, title: job.text || t('screens.another'), device: job.device, deviceLabel: t(`screens.${job.device}`), w, h }
    }),
    notes: Object.entries(notes).flatMap(([screen, list]) => list.map(({ id, at }, n) => ({ id, screen, n: n + 1, x: at?.x ?? null, y: at?.y ?? null })))
  }), [selected, note, jobs, notes, state.devices])

  const hear = (message: FromCanvas): void => {
    const known = 'name' in message && message.name !== null ? find(message.name) : null
    switch (message.type) {
      case 'ready': return setReady(true)
      case 'select': return setSelected(known?.name ?? null)
      case 'fullscreen': return known ? (known.name !== item ? showScreen(known.name) : undefined) : undefined
      case 'move': return known ? void attempt(() => api.screens.place(root, [[known.name, message.x, message.y]])) : undefined
      case 'layout': return void attempt(() => api.screens.place(root, message.places.filter(({ name }) => find(name)).map(({ name, x, y }) => [name, x, y])))
      case 'point':
        setPicking(false)
        setDetails(true)
        return setSpot({ x: message.x, y: message.y, on: message.on })
      case 'note':
        setDetails(true)
        return setNote(message.id)
      // Only after a click of the user: a page could ask for it by itself.
      case 'open': return navigator.userActivation.isActive ? void api.app.openLink(message.url) : undefined
      case 'escape': return picking ? setPicking(false) : open ? showScreen(undefined) : undefined
    }
  }
  const isEmpty = !state.screens.length && !jobs.length
  if (isEmpty) return <NoScreens root={root} state={state} head={head} />
  return (
    <>
      {open ? (
        <PageHead title={open.title} controls={
          <>
            <IconButton icon="message-square-plus" tip={t('screens.add_note')} pressed={picking} onClick={() => setPicking(!picking)} />
            <IconButton icon="panel-right" tip={t('screens.details')} pressed={details} onClick={() => setDetails(!details)} />
            <ScreenMenu root={root} screen={open} changed={state.changed.includes(open.name)} hot={hot} onHot={() => setHot(!hot)} onReload={() => canvas.current?.call('reload')} />
          </>
        }>
          <IconButton className={shared.back} icon="arrow-left" tip={t('screens.all')} style={{ order: -1 }} onClick={() => showScreen(undefined)} />
          <Segments label={t('screens.size')} value={device ?? open.device} onChange={(next) => setDevice(next === open.device ? null : next)} items={state.devices.map(({ id, w, h }) => ({ value: id, icon: DEVICE_ICONS[id], tip: `${t(`screens.${id}`)} · ${w} × ${h}` }))} />
          {open.states.length > 0 && <Select bare name={t('screens.state')} value={look} onChange={setLook} options={[{ value: USUAL, label: t('screens.usual') }, ...open.states.map((value) => ({ value, label: value }))]} />}
        </PageHead>
      ) : (
        <PageHead controls={
          <>
            {about && <><Button small kind="ghost" onClick={() => showScreen(about.name)}>{t('plan.open')}</Button><ScreenMenu root={root} screen={about} changed={state.changed.includes(about.name)} /></>}
            {!about && <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}><MenuItem icon="external-link" onClick={() => void attempt(() => api.screens.openCanvas(root))}>{t('screens.open_browser')}</MenuItem></Menu>}
          </>
        }>{head}</PageHead>
      )}
      <div className={styles.split}>
        <div className={styles.stage}>
          <CanvasFrame ref={canvas} state={state} extra={extra} onMessage={hear} />
          <Jobs root={root} jobs={jobs} />
          {picking && <Leaving as="p" className={styles.pick} role="status">{t('screens.pick_place')}</Leaving>}
          <AskBar key={about?.name ?? ''} root={root} state={state} screen={about} notes={fresh} />
        </div>
        {open && details && <Details key={open.name} root={root} state={state} screen={open} notes={mine} note={note} onNote={setNote} spot={spot} onSpot={setSpot} onClose={() => setDetails(false)} />}
      </div>
    </>
  )
}

function ScreenMenu({ root, screen, changed, hot, onHot, onReload }: { root: string; screen: ScreenInfo; changed: boolean; hot?: boolean; onHot?: () => void; onReload?: () => void }) {
  const remove = async (): Promise<void> => {
    const kept = await attempt(() => api.screens.remove(root, screen.name))
    if (!kept) return
    showScreen(undefined)
    toast({ title: t('screens.removed', { title: screen.title }), actions: [{ label: t('common.undo'), run: () => void attempt(() => api.screens.restore(root, kept)) }] })
  }
  return (
    <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}>
      {changed && <MenuItem icon="undo-2" onClick={() => void attempt(() => api.screens.undo(root, screen.name))}>{t('screens.take_back')}</MenuItem>}
      {onHot && <MenuItem icon="mouse-pointer-click" checked={hot} onClick={onHot}>{t('screens.hotspots')}</MenuItem>}
      {onReload && <MenuItem icon="rotate-cw" onClick={onReload}>{t('screens.reload')}</MenuItem>}
      <MenuItem icon="square-check-big" onClick={() => void makeTask(root, screen)}>{t('screens.to_task')}</MenuItem>
      <MenuItem icon="external-link" onClick={() => void attempt(() => api.screens.openInBrowser(root, screen.name))}>{t('screens.open_browser')}</MenuItem>
      <MenuItem icon="code" onClick={() => goTo({ place: 'code', file: `.cosmo/ui/${screen.name}.html` })}>{t('screens.open_code')}</MenuItem>
      <MenuLine />
      <MenuItem icon="trash" danger onClick={() => void remove()}>{t('common.delete')}</MenuItem>
    </Menu>
  )
}

export const makeTask = (root: string, { name, title }: ScreenInfo): Promise<unknown> => attempt(async () => {
  const file = `.cosmo/ui/${name}.html`
  const [id] = await api.tasks.add(root, [{ title: t('screens.task_title', { title }), detail: t('screens.task_detail', { file }), source: file }])
  toast({ title: t('screens.task_created'), tone: 'ok', actions: [{ label: t('common.open'), run: () => goTo({ place: 'plan', view: 'tasks', item: id! }, root) }] })
})

/** What agents design now, and what went wrong. */
function Jobs({ root, jobs }: { root: string; jobs: readonly ScreenJob[] }) {
  if (!jobs.length) return null
  return (
    <ul className={styles.jobs}>
      {jobs.map(({ id, state, text, does, error }) => (
        <li key={id} data-state={state} role={state === 'failed' ? 'alert' : undefined}>
          {state === 'failed' && <Icon name="circle-x" size={13} color="var(--err)" />}
          <span className="cut" data-tip={error ?? text}>{error ?? `${t(state === 'queued' ? 'screens.queued' : does === 'change' ? 'screens.revising' : 'screens.generating')} ${text}`}</span>
          <IconButton icon="x" size={20} tip={t(state === 'failed' ? 'plan.dismiss' : 'plan.stop')} onClick={() => void attempt(() => api.screens.dropJobs(root, [id]))} />
        </li>
      ))}
    </ul>
  )
}

function NoScreens({ root, state, head }: { root: string; state: ScreensState; head: React.ReactNode }) {
  const plan = useLive(live.plan.state, root)
  return (
    <>
      <PageHead>{head}</PageHead>
      <div className={styles.none}>
        <Empty icon="panels-top-left" title={t('screens.empty')} hint={t('screens.start_hint')}>
          {(plan?.requirements.length ?? 0) > 0 && <Button onClick={() => void planStep(root, 'ui_design')}>{t('screens.from_requirements')}</Button>}
        </Empty>
        <AskBar root={root} state={state} screen={null} notes={[]} autoFocus />
      </div>
    </>
  )
}
