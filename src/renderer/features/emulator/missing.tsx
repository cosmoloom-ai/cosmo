import type { EmulatorList } from '../../../shared/emulator'
import { Button } from '../../kit/button'
import { Menu } from '../../kit/menu'
import { Icon } from '../../kit/icon'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './emulator.module.css'

type Tools = 'ios' | 'android' | 'emulator'
const PAGES: Record<Tools, string> = {
  ios: 'https://apps.apple.com/app/xcode/id497799835', android: 'https://developer.android.com/studio', emulator: 'https://developer.android.com/studio/run/emulator'
}
const missingOf = ({ ios, android }: EmulatorList): Tools[] => [
  ...(ios === false ? ['ios' as const] : []), ...(android.adb ? (android.emulator ? [] : ['emulator' as const]) : android.emulator ? [] : ['android' as const])
]

const Tool = ({ tools }: { tools: Tools }) => (
  <div className={styles.tool}>
    <b>{t(tools === 'ios' ? 'emulator.ios' : 'emulator.android')}</b>
    <p>{t(`emulator.missing_${tools}`)}</p>
    <Button small icon="external-link" onClick={() => void attempt(() => api.app.openLink(PAGES[tools]))}>{t(tools === 'ios' ? 'emulator.get_ios' : 'emulator.get_android')}</Button>
  </div>
)

/** Nothing is there: what to install, and where from. */
export const Missing = ({ list }: { list: EmulatorList }) => (
  <div className={styles.missing}>
    <Icon name="smartphone" size={20} />
    <h3>{t('emulator.missing')}</h3>
    <p>{t('emulator.missing_hint')}</p>
    <div className={styles.tools}>{missingOf(list).map((tools) => <Tool key={tools} tools={tools} />)}</div>
  </div>
)

/** Under the devices: the kind of device this computer has no tools for. */
export const MissingTools = ({ list }: { list: EmulatorList }) => missingOf(list).map((tools) => (
  <Menu key={tools} role="dialog" side="top" className={styles.hint} trigger={<button type="button" className={styles.absent}><Icon name="plus" />{t(tools === 'ios' ? 'emulator.ios' : 'emulator.android')}</button>}><Tool tools={tools} /></Menu>
))
