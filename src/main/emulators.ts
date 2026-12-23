import { attach, attached, capture, Device, devices, shutDown, touchDevice } from '../core/emulator'
import { boot, isUp, showSimulator, startVirtual, virtualDevices, virtualName } from '../core/emulator/start'
import { adb, emulatorProgram, lookForSimctl, simctlAvailable } from '../core/emulator/tools'
import { Emitter } from '../core/util/emitter'
import { type EmulatorDevice, type EmulatorList, type EmulatorScreen, type EmulatorTouch, pngSize } from '../shared/emulator'
import { text, why } from './text'

/** Devices are asked for again this often while the dialog is open. */
const AGAIN_MS = 2500
/** A virtual device that does not come up within this did not start. */
const STARTS_WITHIN_MS = 180_000
/** Between two pictures: taking one takes most of a second by itself. A screen that stands still is looked at less often. */
const [NEXT_MS, STILL_MS, ASLEEP_MS, FAILED_MS] = [30, 300, 900, 1500]
const [STILL_AFTER, ASLEEP_AFTER] = [3, 12]

type Send = (screen: EmulatorScreen) => void
type Busy = { state: 'starting' | 'stopping'; since: number }

/** Emulators, simulators and connected phones for the window. Nothing is asked and no picture is taken while nobody looks. */
export class Emulators extends Emitter<{ change: void }> {
  /** What runs, by the key the window knows it by. */
  private running = new Map<string, Device>()
  private readonly busy = new Map<string, Busy>()
  private readonly touching = new Map<string, Promise<void>>()
  /** The virtual device behind a serial. */
  private readonly names = new Map<string, string>()
  private readonly screens = new Map<string, Screen>()
  private readers = 0
  private clock: NodeJS.Timeout | null = null

  /** `isInFront`: whether the user has Cosmo before them. Behind other apps only what is on its way is asked about. */
  constructor(private readonly isInFront: () => boolean) {
    super()
  }

  /** Calls whenever the list may have changed. */
  follow(changed: () => void): () => void {
    const off = this.on('change', changed)
    this.readers++
    this.clock ??= setInterval(() => (this.isInFront() || this.busy.size > 0) && this.emit('change'), AGAIN_MS)
    return () => {
      off()
      if (--this.readers > 0) return
      if (this.clock) clearInterval(this.clock)
      this.clock = null
    }
  }

  /** `folder`: whose device `attached` says. */
  async list(folder: string): Promise<EmulatorList> {
    const [there, virtual, simctl] = await Promise.all([devices(), virtualDevices(), simctlAvailable()])
    for (const serial of this.names.keys()) if (!there.some(({ id }) => id === serial)) this.names.delete(serial)
    await Promise.all(there.filter((d) => d.platform === 'android' && d.emulator && !this.names.has(d.id)).map(async ({ id }) => {
      const name = await virtualName(id)
      if (name) this.names.set(id, name)
    }))
    const keyed = there.map((device) => ({ device, key: this.keyOf(device) }))
    this.running = new Map(keyed.filter(({ device }) => Device.running(device)).map(({ device, key }) => [key, device]))
    await this.settle()
    const rows = keyed.map(({ device, key }): EmulatorDevice => ({
      key, name: this.names.get(device.id)?.replaceAll('_', ' ') ?? device.name, platform: device.platform, version: device.version ?? '', virtual: device.emulator,
      state: this.busy.get(key)?.state ?? stateOf(device)
    }))
    const off = virtual.map((name) => ({ name, key: `avd ${name}` })).filter(({ key }) => !rows.some((row) => row.key === key))
    const mine = folder ? attached(folder) : null
    const sleeping = off.map(({ name, key }): EmulatorDevice => ({ key, name: name.replaceAll('_', ' '), platform: 'android', version: '', virtual: true, state: this.busy.get(key)?.state ?? 'off' }))
    return {
      devices: [...rows, ...sleeping].sort(inOrder),
      android: { adb: adb() !== null, emulator: emulatorProgram() !== null },
      ios: process.platform === 'darwin' ? simctl : null,
      attached: mine && this.keyOf(mine)
    }
  }

  private keyOf({ id }: Device): string {
    const name = this.names.get(id)
    return name ? `avd ${name}` : id
  }

  /** What was started and is up, and what was stopped and is gone, is no longer on its way. */
  private async settle(): Promise<void> {
    for (const [key, { state, since }] of [...this.busy]) {
      const device = this.running.get(key)
      const isDone = state === 'stopping' ? !device : device !== undefined && (device.platform === 'ios' || (await isUp(device.id)))
      if (isDone || Date.now() - since > STARTS_WITHIN_MS) this.busy.delete(key)
    }
  }

  private device(key: string): Device {
    const device = this.running.get(key)
    if (!device) throw new Error(text('emulator.not_running'))
    return device
  }

  /** Returns once it is on its way; throws when it says at once that it cannot. */
  async start(key: string): Promise<void> {
    if (this.busy.has(key) || this.running.has(key)) return
    this.mark(key, 'starting')
    try {
      if (!key.startsWith('avd ')) return await boot(key)
      const { ended } = startVirtual(key.slice('avd '.length))
      const early = await Promise.race([ended, new Promise<null>((done) => setTimeout(() => done(null), AGAIN_MS))])
      if (early !== null) throw new Error(early || text('emulator.did_not_start'))
      void ended.then(() => this.mark(key, null))
    } catch (e) {
      this.mark(key, null)
      throw e
    } finally {
      this.emit('change')
    }
  }

  async stop(key: string): Promise<void> {
    const device = this.device(key)
    this.mark(key, 'stopping')
    try {
      await shutDown(device)
    } catch (e) {
      this.mark(key, null)
      throw e
    } finally {
      this.emit('change')
    }
  }

  private mark(key: string, state: Busy['state'] | null): void {
    if (state) this.busy.set(key, { state, since: Date.now() })
    else this.busy.delete(key)
    this.emit('change')
  }

  /** One after another: each is a command of its own to the device, and an Enter would overtake the words before it. */
  touch(key: string, { name, ...params }: EmulatorTouch): Promise<void> {
    const next = (this.touching.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const screen = this.screens.get(key)
      await touchDevice(this.device(key), name, params, screen?.size)
      screen?.hurry()
    })
    this.touching.set(key, next)
    return next
  }

  /** Which device the agents that work in a folder use when they name none; null: none of its own. */
  attach(folder: string, key: string | null): void {
    attach(folder, key === null ? null : this.device(key))
    this.emit('change')
  }

  capture = (key: string): Promise<Uint8Array> => capture(this.device(key))
  /** In Apple's own window. */
  showOutside = (key: string): Promise<void> => showSimulator(this.device(key).id)

  /** The developer tools may have been installed meanwhile. */
  async lookAgain(): Promise<void> {
    await lookForSimctl()
    this.emit('change')
  }

  /** Follows the screen of a device that runs. */
  watch(key: string, send: Send): () => void {
    const screen = this.screens.get(key) ?? new Screen(() => capture(this.device(key)))
    this.screens.set(key, screen)
    const stop = screen.follow(send)
    return () => {
      stop()
      if (screen.isUnwatched) this.screens.delete(key)
    }
  }
}

/** Connected ones first. Whether one runs does not move it. */
const inOrder = (a: EmulatorDevice, b: EmulatorDevice): number =>
  Number(a.virtual) - Number(b.virtual) || a.platform.localeCompare(b.platform) || b.version.localeCompare(a.version, undefined, { numeric: true }) || a.name.localeCompare(b.name, undefined, { numeric: true })

function stateOf(device: Device): EmulatorDevice['state'] {
  if (Device.running(device)) return 'running'
  if (device.state === 'Booting') return 'starting'
  if (device.state === 'Shutting Down') return 'stopping'
  if (device.state === 'unauthorized') return 'blocked'
  return device.platform === 'ios' ? 'off' : 'offline'
}

/** The pictures of one screen, one after the other, for everybody who looks at it. */
class Screen {
  size: [number, number] | undefined
  private readonly watchers = new Set<Send>()
  private last: Buffer | null = null
  private still = 0
  private isRunning = false
  private wake: (() => void) | null = null

  constructor(private readonly take: () => Promise<Buffer>) {}

  get isUnwatched(): boolean {
    return this.watchers.size === 0
  }

  follow(send: Send): () => void {
    this.watchers.add(send)
    if (this.last) send({ picture: this.last })
    if (!this.isRunning) void this.run()
    return () => {
      this.watchers.delete(send)
      this.hurry()
    }
  }

  /** Something was done: the next picture is wanted now. */
  hurry(): void {
    this.still = 0
    this.wake?.()
  }

  private async run(): Promise<void> {
    this.isRunning = true
    while (this.watchers.size > 0) await this.pause(await this.next())
    this.isRunning = false
  }

  /** Takes a picture; returns how long to wait before the next one. */
  private async next(): Promise<number> {
    try {
      const picture = await this.take()
      if (this.last?.equals(picture)) this.still++
      else {
        this.still = 0
        this.last = picture
        this.size = pngSize(picture)
        this.tell({ picture })
      }
    } catch (e) {
      this.last = null
      this.tell({ error: why(e) })
      return FAILED_MS
    }
    if (this.still < STILL_AFTER) return NEXT_MS
    return this.still < ASLEEP_AFTER ? STILL_MS : ASLEEP_MS
  }

  private readonly tell = (screen: EmulatorScreen): void => this.watchers.forEach((send) => send(screen))

  private pause(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(() => this.wake?.(), ms)
      this.wake = () => {
        clearTimeout(timer)
        this.wake = null
        done()
      }
    })
  }
}
