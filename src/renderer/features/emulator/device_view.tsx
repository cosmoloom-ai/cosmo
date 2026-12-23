import { useState } from 'react'
import type { EmulatorDevice, EmulatorTouch } from '../../../shared/emulator'
import { flat, type Work } from '../../../shared/work'
import { Button, IconButton } from '../../kit/button'
import { Menu, MenuItem, MenuTitle } from '../../kit/menu'
import { AgentGlyph, Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { addFiles, focusBox } from '../chat/drafts'
import { openWork, useWork } from '../work/work'
import styles from './emulator.module.css'
import { Screen } from './screen'

interface ViewProps {
  device: EmulatorDevice
  attached: boolean
  /** Whose agents are asked about. */
  folder: string
  task: Work | undefined
  /** A picture went into a message: the user goes on there. */
  onDone: () => void
}

/** One device: its screen when it runs, else what to do about it. */
export function DeviceView({ device, attached, folder, task, onDone }: ViewProps) {
  const { key, name, platform, state, virtual } = device
  const [wide, setWide] = useState(false)
  const touch = (one: EmulatorTouch): void => {
    const letter = one.name === 'type' && /[^\x20-\x7e\t\r\n]/u.exec(one.text)?.[0]
    if (letter) toast({ id: 'emulator typing', title: t('emulator.letters', { letter }) })
    else void attempt(() => api.emulator.touch(key, one))
  }
  const isAndroid = platform === 'android'
  return (
    <section className={styles.device} aria-label={name}>
      <header>
        <b className="cut">{name}</b>
        <span className="grow" />
        {state === 'running' && (
          <>
            {!isAndroid && <Button small onClick={() => void attempt(() => api.emulator.showOutside(key))}>{t('emulator.open_simulator')}</Button>}
            {virtual && <Button small icon="circle-stop" onClick={() => void attempt(() => api.emulator.stop(key))}>{t('emulator.stop')}</Button>}
          </>
        )}
      </header>
      <div className={styles.stage}>
        {state === 'running' && <Screen device={device} onTouch={isAndroid ? touch : undefined} onTurned={setWide} />}
        {state === 'off' && <Empty icon="smartphone" title={t('emulator.off')}><Button kind="primary" icon="play" onClick={() => void attempt(() => api.emulator.start(key))}>{t('emulator.start')}</Button></Empty>}
        {state === 'starting' && <Empty icon="smartphone" title={name} hint={t('emulator.starting_hint')}><Busy>{t('emulator.starting')}</Busy></Empty>}
        {state === 'stopping' && <Busy>{t('emulator.stopping')}</Busy>}
        {(state === 'blocked' || state === 'offline') && <Empty icon="smartphone" title={t(`emulator.${state}`)} hint={t(`emulator.${state}_hint`)} />}
      </div>
      {state === 'running' && (
        <footer>
          {isAndroid ? (
            <>
              <IconButton icon="arrow-left" tip={t('emulator.back')} onClick={() => touch({ name: 'key', key: 'back' })} />
              <IconButton icon="house" tip={t('emulator.home')} onClick={() => touch({ name: 'key', key: 'home' })} />
              <IconButton icon="layout-grid" tip={t('emulator.recents')} onClick={() => touch({ name: 'key', key: 'app_switch' })} />
              <IconButton icon="rotate-cw" tip={t('emulator.rotate')} onClick={() => touch({ name: 'rotate', orientation: wide ? 'portrait' : 'landscape_left' })} />
            </>
          ) : <small>{t('emulator.ios_view')}</small>}
          <span className="grow" />
          <IntoMessage device={device} task={task} onDone={onDone} />
          {folder && (
            <Menu align="end" side="top" trigger={<IconButton icon="ellipsis" tip={t('common.more')} />}>
              <MenuItem checked={attached} hint={t('emulator.attach_hint')} onClick={() => void attempt(() => api.emulator.attach(folder, attached ? null : key))}>{t(task ? 'emulator.attach_task' : 'emulator.attach_project')}</MenuItem>
            </Menu>
          )}
        </footer>
      )}
    </section>
  )
}

/** Puts the screen as it is now into the message box of a task: the one on screen, or one the user picks. */
function IntoMessage({ device, task, onDone }: Pick<ViewProps, 'device' | 'task' | 'onDone'>) {
  const root = useRoot()
  const tasks = flat(useWork() ?? []).filter((one) => one.root === root && !one.mission)
  const put = (to: Work): Promise<unknown> => attempt(async () => {
    const path = await api.files.keepPicture(to.root, await api.emulator.picture(device.key))
    addFiles({ root: to.root, id: to.id }, [path])
    onDone()
    openWork(to)
    focusBox()
  })
  if (task) return <Button small icon="image" onClick={() => void put(task)}>{t('emulator.message')}</Button>
  if (!tasks.length) return <Button small icon="image" disabled tip={t('emulator.no_tasks')}>{t('emulator.message')}</Button>
  return (
    <Menu align="end" side="top" trigger={<Button small icon="image">{t('emulator.message')}</Button>}>
      <MenuTitle>{t('emulator.message_to')}</MenuTitle>
      {tasks.map((one) => <MenuItem key={one.id} lead={<AgentGlyph agent={one.agent} size={14} />} onClick={() => void put(one)}>{one.title}</MenuItem>)}
    </Menu>
  )
}
