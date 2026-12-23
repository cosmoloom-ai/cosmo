import fsp from 'node:fs/promises'
import path from 'node:path'
import { configDir } from './config/dir'
import { MethodError } from './control_messages'
import { gesture, gesturePoints, keycode, rotation, type Size, swipe, toPixel, typing } from './emulator/input'
import { adb, adbShell, LIMIT_MS, runAdb, simctl, simctlAvailable } from './emulator/tools'
import { boot, startVirtual, virtualDevices } from './emulator/start'
import { slug } from './model'
import { readJson, updateJson, writeAtomic } from './store'
import { bool, fields, list, oneOf, str } from './util/fields'
import { comparable } from './util/paths'

/**
 * `cosmo emulator`: a worktree attaches one Android emulator or device (through `adb`) or, on macOS, an iOS Simulator
 * (`xcrun simctl`); agents then touch it at positions from 0 to 1, type, press its keys, turn it and look at its screen.
 * Nothing is installed. A Simulator takes no touches or typing from `simctl`: those answer `unsupported_on_ios`.
 */

const PLATFORMS = ['android', 'ios'] as const
export type Platform = (typeof PLATFORMS)[number]

export interface Device {
  /** adb serial or simulator id. */
  id: string
  name: string
  platform: Platform
  /** `device`, `offline`, `unauthorized`, `Booted`… */
  state: string
  emulator: boolean
  /** `iOS 18.2`: simulators of several versions have the same names. */
  version?: string
}

export const Device = {
  from(raw: unknown): Device {
    const { id, name, platform, state, emulator } = fields(raw)
    return { id: str(id), name: str(name), platform: oneOf(platform, PLATFORMS), state: str(state), emulator: bool(emulator) }
  },
  running: (d: Device): boolean => d.state === 'device' || d.state === 'Booted'
}

/** Every device there is; none of a kind whose tool is missing. */
export async function devices(): Promise<Device[]> {
  const android = runAdb(null, ['devices', '-l']).then((out) => parseAdbDevices(out.toString('utf8')))
  const ios = simctlAvailable().then((there) => (there ? simctl(['list', 'devices', '--json']).then(parseSimctl) : []))
  return (await Promise.all([android.catch(() => []), ios.catch(() => [])])).flat()
}

/** `adb devices -l`. */
export function parseAdbDevices(text: string): Device[] {
  const [, rows = ''] = text.split(/^List of devices.*$/m)
  return rows.split('\n').flatMap((row): Device[] => {
    const [id, state, ...details] = row.trim().split(/\s+/)
    if (!id || !state) return []
    const model = details.find((d) => d.startsWith('model:'))?.slice('model:'.length)
    return [{ id, name: model?.replaceAll('_', ' ') ?? id, platform: 'android', state, emulator: id.startsWith('emulator-') }]
  })
}

/** The iOS simulators of `simctl list devices --json` that can be started. */
export function parseSimctl(json: string): Device[] {
  const runtimes = Object.entries(fields(fields(JSON.parse(json)).devices)).filter(([runtime]) => runtime.includes('iOS'))
  return runtimes
    .flatMap(([runtime, all]) => list(all, fields).map((d) => ({ d, version: /iOS-(.+)$/.exec(runtime)?.[1]?.replaceAll('-', '.') })))
    .filter(({ d }) => d.isAvailable === true)
    .map(({ d, version }) => ({ id: str(d.udid), name: str(d.name), platform: 'ios', state: str(d.state), emulator: true, ...(version && { version: `iOS ${version}` }) }))
}

// Attachments, one for each worktree.

const attachedFile = (): string => path.join(configDir(), 'emulator', 'attached.json')

interface Attached {
  by_worktree: Record<string, Device>
}

const readAttached = (raw: unknown): Attached => ({
  by_worktree: Object.fromEntries(Object.entries(fields(fields(raw).by_worktree)).map(([key, device]) => [key, Device.from(device)]))
})

/** The device attached to a worktree. */
export const attached = (worktree: string): Device | null => readJson(attachedFile(), readAttached).by_worktree[comparable(worktree)] ?? null

export function attach(worktree: string, device: Device | null): void {
  updateJson(attachedFile(), readAttached, ({ by_worktree }) => {
    if (device) by_worktree[comparable(worktree)] = device
    else delete by_worktree[comparable(worktree)]
  })
}

function detachEverywhere(id: string): void {
  updateJson(attachedFile(), readAttached, ({ by_worktree }) => {
    for (const [key, device] of Object.entries(by_worktree)) if (device.id === id) delete by_worktree[key]
  })
}

// Commands.

/** What a command may say: positions as fractions of the screen. */
type Params = Record<string, unknown>

const invalid = (message: string): MethodError => new MethodError('invalid_argument', message)

function text(p: Params, name: string): string {
  const value = p[name]
  if (typeof value !== 'string' || !value) throw invalid(`${name} is required`)
  return value
}

function position(p: Params, name: string): number {
  const value = p[name]
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof n !== 'number' || Number.isNaN(n)) throw invalid(`--${name} (a number 0–1) is required`)
  return n
}

/** Milliseconds a touch takes. */
function duration(p: Params, usual: number): number {
  const ms = Number(p.duration ?? usual)
  return Number.isFinite(ms) ? Math.min(Math.max(Math.round(ms), 0), 60_000) : usual
}

/** The device a command is for: the one it names, else the worktree's, else the only one that runs. */
async function target(p: Params): Promise<Device> {
  if (typeof p.device === 'string' && p.device) {
    const want = p.device
    const all = await devices()
    const found = all.find((d) => d.id === want) ?? all.find((d) => d.name.toLowerCase() === want.toLowerCase())
    if (!found) throw new MethodError('device_not_found', `no device \`${want}\` (see cosmo emulator list)`)
    return found
  }
  const mine = typeof p.worktree === 'string' && p.worktree ? attached(p.worktree) : null
  if (mine) return mine
  const running = (await devices()).filter(Device.running)
  if (running.length > 1) throw new MethodError('ambiguous_device', 'several devices are running; cosmo emulator attach <id> first, or pass --device')
  if (running[0]) return running[0]
  const tools = adb() !== null || (await simctlAvailable())
  throw new MethodError(
    'no_device',
    tools ? 'no running emulator or device; start one, then cosmo emulator attach' : 'adb was not found and there is no iOS Simulator; nothing to attach'
  )
}

/** The size of the screen in pixels as it is held now; where a device does not say that, the one set by hand, else its own. */
export function parseSize(text: string): Size | null {
  const found = /\bcur=(\d+)x(\d+)/.exec(text) ?? /^Override size:\s*(\d+)x(\d+)/m.exec(text) ?? /^Physical size:\s*(\d+)x(\d+)/m.exec(text)
  return found && [Number(found[1]), Number(found[2])]
}

async function screenSize(d: Device): Promise<Size> {
  // `wm size` knows nothing of how the device is turned, and touches go by that.
  const said = await adbShell(d.id, 'wm size; dumpsys window displays | grep -m1 cur=')
  const size = parseSize(said)
  if (!size) throw new MethodError('adb_failed', `unexpected \`wm size\`: ${said.trim()}`)
  return size
}

const PNG = Buffer.from('\x89PNG', 'latin1')

const shots = (): string => path.join(configDir(), 'emulator', 'shots')

/** What the device's screen shows now, as PNG. */
export async function capture(d: Device): Promise<Buffer> {
  if (d.platform === 'android') {
    const png = await runAdb(d.id, ['exec-out', 'screencap', '-p'])
    if (!png.subarray(0, 4).equals(PNG)) throw new MethodError('adb_failed', 'screencap returned no PNG')
    return png
  }
  // `simctl` writes files only.
  const file = path.join(shots(), `${slug(d.id)}-${process.pid}-${++captures}.png`)
  await fsp.mkdir(shots(), { recursive: true })
  try {
    await simctl(['io', d.id, 'screenshot', file])
    return await fsp.readFile(file)
  } finally {
    await fsp.rm(file, { force: true })
  }
}
let captures = 0

/** Save the device's screen; returns the picture's path. */
export async function screenshot(d: Device): Promise<string> {
  const file = path.join(shots(), `${slug(d.id)}.png`)
  // Whole at once: somebody may be reading the last one.
  writeAtomic(file, await capture(d))
  return file
}

/** The touches and keys, as lines for the device's shell; `ms`: how much longer than usual they take. */
const TOUCHES: Record<string, (p: Params, size: () => Promise<Size>) => Promise<{ command: string; ms?: number; answer?: object }>> = {
  async tap(p, size) {
    const [width, height] = await size()
    const at = { x: toPixel(position(p, 'x'), width), y: toPixel(position(p, 'y'), height) }
    return { command: `input tap ${at.x} ${at.y}`, answer: at }
  },
  async swipe(p, size) {
    const ms = duration(p, 300)
    return { command: swipe([position(p, 'x1'), position(p, 'y1')], [position(p, 'x2'), position(p, 'y2')], ms, await size()), ms }
  },
  async gesture(p, size) {
    const points = gesturePoints(text(p, 'points'))
    const ms = duration(p, 400)
    return { command: gesture(points, ms, await size()), ms }
  },
  // It types key by key.
  type: async (p) => ({ command: typing(text(p, 'text')), ms: 20 * text(p, 'text').length }),
  async key(p) {
    const code = keycode(text(p, 'key'))
    return { command: `input keyevent ${code}`, answer: { keycode: code } }
  },
  async rotate(p) {
    const orientation = text(p, 'orientation')
    const turn = rotation(orientation)
    return { command: `settings put system accelerometer_rotation 0 && settings put system user_rotation ${turn}`, answer: { orientation } }
  }
}

/** Run one command (`list`, `tap`…) for the caller's worktree. Throws `MethodError`. */
export async function execute(command: string, params: Params): Promise<object> {
  const worktree = typeof params.worktree === 'string' ? params.worktree : ''
  if (Object.hasOwn(TOUCHES, command)) return touch(command, params)
  switch (command) {
    case 'list': {
      const [all, simulators, virtual] = await Promise.all([devices(), simctlAvailable(), virtualDevices()])
      const mine = worktree ? attached(worktree)?.id : null
      return { devices: all.map((d) => ({ ...d, attached: d.id === mine })), adb: adb(), simctl: simulators, virtual }
    }
    case 'attach': {
      if (!worktree) throw invalid('no worktree to attach to')
      const device = await target(params)
      attach(worktree, device)
      return { attached: device, worktree }
    }
    case 'detach':
      if (worktree) attach(worktree, null)
      return {}
    case 'screenshot': {
      const device = await target(params)
      return { path: await screenshot(device), device: device.id }
    }
    case 'start': {
      const name = text(params, 'device')
      const known = (await devices()).find((d) => d.id === name || d.name.toLowerCase() === name.toLowerCase())
      if (known && Device.running(known)) return { started: known.id }
      if (known?.platform === 'ios') await boot(known.id)
      else if ((await virtualDevices()).includes(name)) startVirtual(name)
      else throw new MethodError('device_not_found', `no emulator \`${name}\` (see cosmo emulator list)`)
      return { started: name }
    }
    case 'kill': {
      const device = await target(params)
      await shutDown(device)
      return { killed: device.id }
    }
  }
  throw new MethodError('unknown_command', `unknown \`cosmo emulator ${command}\``)
}

const touch = async (name: string, params: Params): Promise<object> => touchDevice(await target(params), name, params)

/** Touches one device; `size`: that of its screen as it is turned now, when the caller knows it. */
export async function touchDevice(device: Device, name: string, params: Params, size?: Size): Promise<object> {
  if (device.platform === 'ios') {
    throw new MethodError('unsupported_on_ios', `${name} is not possible on an iOS Simulator through simctl (${device.name}); use an Android emulator`)
  }
  const { command, ms = 0, answer = {} } = await TOUCHES[name]!(params, () => (size ? Promise.resolve(size) : screenSize(device)))
  await adbShell(device.id, command, LIMIT_MS + ms)
  return answer
}

/** Shuts an emulator down; no worktree has it any more. */
export async function shutDown(d: Device): Promise<void> {
  // It waits for the simulator to stop.
  if (d.platform === 'ios') await simctl(['shutdown', d.id], LIMIT_MS * 3)
  else if (d.emulator) await runAdb(d.id, ['emu', 'kill'])
  else throw invalid(`${d.name} is a real device; only emulators are shut down`)
  detachEverywhere(d.id)
}
