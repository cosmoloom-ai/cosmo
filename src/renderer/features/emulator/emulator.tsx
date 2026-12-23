import { useEffect, useState } from 'react'
import type { EmulatorDevice, EmulatorList } from '../../../shared/emulator'
import { flat, type Work } from '../../../shared/work'
import type { OverlayProps } from '../../app/overlays'
import { IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { usePage, useRoot } from '../../lib/nav'
import frame from '../programs/programs.module.css'
import { useWork } from '../work/work'
import { DeviceView } from './device_view'
import styles from './emulator.module.css'
import { Missing, MissingTools } from './missing'

/** The task on screen: its agents are asked about, and it gets the pictures. */
function useTask(): Work | undefined {
  const root = useRoot()
  const page = usePage()
  const work = useWork() ?? []
  return page.place === 'task' ? flat(work).find((one) => one.root === root && one.id === page.run) : undefined
}

/** Phones and tablets: what there is, and the screen of one of them. */
export default function Emulator({ onClose }: OverlayProps<'emulator'>) {
  const root = useRoot()
  const task = useTask()
  const folder = task?.cwd ?? root ?? ''
  const list = useLive(live.emulator.list, folder)
  const [chosen, choose] = useState<string | null>(null)
  const device = list && shown(list, chosen)
  const key = device?.key
  // The first one shown stays, also when it is stopped.
  useEffect(() => void (key && choose(key)), [key])
  return (
    <Dialog name={t('emulator.title')} width={920} onClose={onClose} className={styles.dialog}>
      <div className={frame.frame} data-testid="emulator">
        <header>
          <h2>{t('emulator.title')}</h2>
          <span className="grow" />
          <IconButton icon="refresh-cw" tip={t('emulator.look_again')} onClick={() => attempt(() => api.emulator.lookAgain())} />
          <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
        </header>
        {!list && <div className={styles.alone}><Busy>{t('emulator.loading')}</Busy></div>}
        {list && !device && <div className={styles.alone}><Nothing list={list} /></div>}
        {list && device && (
          <div className={styles.sides}>
            <nav aria-label={t('emulator.title')}>
              <ul>{list.devices.map((one) => <li key={one.key}><Row device={one} active={one.key === device.key} attached={one.key === list.attached} onClick={() => choose(one.key)} /></li>)}</ul>
              <MissingTools list={list} />
            </nav>
            <DeviceView key={device.key} device={device} attached={device.key === list.attached} folder={folder} task={task} onDone={onClose} />
          </div>
        )}
      </div>
    </Dialog>
  )
}

/** The one the user chose, else the one their agents use, else one that runs. */
const shown = ({ devices, attached }: EmulatorList, chosen: string | null): EmulatorDevice | undefined =>
  devices.find(({ key }) => key === chosen) ?? devices.find(({ key }) => key === attached) ?? devices.find(({ state }) => state === 'running') ?? devices[0]

function Row({ device, active, attached, onClick }: { device: EmulatorDevice; active: boolean; attached: boolean; onClick: () => void }) {
  const kind = device.virtual ? device.version || t('emulator.android') : t('emulator.real')
  return (
    <button type="button" className={styles.row} aria-current={active || undefined} data-state={device.state} onClick={onClick}>
      <Icon name={/ipad|tablet/i.test(device.name) ? 'tablet' : 'smartphone'} />
      <span className={styles.names}>
        <b className="cut">{device.name}</b>
        <small className="cut">{[kind, attached && t('emulator.attached')].filter(Boolean).join(' · ')}</small>
      </span>
      {device.state !== 'off' && <i className={styles.state} role="img" aria-label={t(`emulator.${device.state}`)} data-tip={t(`emulator.${device.state}`)} />}
    </button>
  )
}

/** The tools are there and no device is, or there are no tools at all. */
function Nothing({ list }: { list: EmulatorList }) {
  if (!list.ios && !list.android.adb && !list.android.emulator) return <Missing list={list} />
  return (
    <Empty icon="smartphone" title={t('emulator.none')} hint={[list.ios && t('emulator.none_ios'), (list.android.adb || list.android.emulator) && t('emulator.none_android')].filter(Boolean).join(' ')} />
  )
}
