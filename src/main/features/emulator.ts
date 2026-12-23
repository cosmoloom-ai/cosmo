import type { EmulatorList, EmulatorScreen, EmulatorTouch } from '../../shared/emulator'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'

/** Android emulators, iOS simulators and connected phones. */
export const emulatorFeature = ({ emulators }: App) => ({
  call: {
    start: (key: string): Promise<void> => emulators.start(key),
    stop: (key: string): Promise<void> => emulators.stop(key),
    touch: (key: string, touch: EmulatorTouch): Promise<void> => emulators.touch(key, touch),
    attach: (folder: string, key: string | null): void => emulators.attach(folder, key),
    /** Its screen as it is now, as PNG. */
    picture: (key: string): Promise<Uint8Array> => emulators.capture(key),
    showOutside: (key: string): Promise<void> => emulators.showOutside(key),
    lookAgain: (): Promise<void> => emulators.lookAgain()
  },
  live: {
    /** The key is the folder whose agents' device is asked for; empty: none. */
    list: snapshot<string, EmulatorList>((folder) => emulators.list(folder), (_folder, changed) => emulators.follow(changed)),
    /** The screen of one device, only while somebody follows it. */
    screen: stream<string, null, EmulatorScreen>((key, send) => emulators.watch(key, (patch) => send({ patch })))
  }
})
