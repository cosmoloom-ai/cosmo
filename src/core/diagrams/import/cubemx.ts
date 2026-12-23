import { BoardDrawing } from './board'
import { frequencyText } from './hdl_names'
import { byReference } from './kicad_schematic'
import type { PinDir } from './part_names'
import { type Draft, type Labels, warning } from './types'

const MCU = 'MCU'

/** A pin of the microcontroller as the project sets it up. */
interface PinSetup {
  signal: string | null
  mode: string | null
  label: string | null
}

interface Peripheral {
  bus: string
  /** `SDA=PB7 (sensor)`. */
  functions: string[]
}

/**
 * STM32CubeMX projects (`.ioc`) → a board drawing; null when the text is not one. The file describes only the microcontroller: a pin per
 * peripheral in use and per GPIO, crystals for its oscillators, and for what must be at the other end of a bus an unnamed device.
 */
export function parseIoc(text: string, labels: Labels): Draft | null {
  const props = readProperties(text)
  const get = (key: string): string | null => props.get(key) || null
  const pins = readPins(props)
  const [part, name, family] = [get('Mcu.UserName'), get('Mcu.Name'), get('Mcu.Family')]
  if (!part && !name && !family && !pins.length) return null

  const board = new BoardDrawing()
  // Mcu.Name may stand for several parts: STM32F401R(D-E)Tx.
  const partNumber = part ?? (name && !/[()]/.test(name) ? name : null)
  const kind = /^STM32MP/i.test(family ?? part ?? name ?? '') ? 'soc' : 'mcu'
  board.part(MCU, { label: partNumber ?? name ?? family ?? 'MCU', kind, partNumber, package: get('Mcu.Package') })

  const { peripherals, gpios, oscillators } = sortPins(pins, props)
  const lines = [...peripherals].map(([p, { functions }]) => `${p}: ${functions.join(', ')}`)
  const labelled = gpios.filter((g) => g.label).map((g) => `${g.label}=${g.pin}`)
  board.describe(MCU, labelled.length ? [...lines, `GPIO: ${labelled.join(', ')}`] : lines)
  const placeholders = addPeripherals(board, peripherals, labels)
  for (const { pin, dir, label } of gpios) board.pin(MCU, { name: pin, number: null, dir, ...(label ? { net: label } : {}) })
  for (const [oscillator, mode] of oscillators) {
    const frequency = frequencyText(Number(get(`RCC.${oscillator}_VALUE`)))
    board.part(oscillator, { label: frequency ? `${oscillator} ${frequency}` : oscillator, description: mode, kind: 'crystal' })
    board.net(oscillator, [{ part: oscillator, pin: 'OSC', dir: 'out', driver: true }, { part: MCU, pin: oscillator, dir: 'in' }], { bus: 'clock' })
  }
  return board.finish(get('ProjectManager.ProjectName') ?? partNumber ?? name ?? 'MCU', placeholders ? [warning('placeholders', placeholders)] : [])
}

const ESCAPED: Record<string, string> = { n: '\n', r: '\r', t: '\t', f: '\f' }

const unescape = (text: string): string =>
  text.trim().replace(/\\(?:u([\da-fA-F]{4})|([^]))/g, (_, code: string | undefined, c: string) => (code ? String.fromCharCode(parseInt(code, 16)) : (ESCAPED[c] ?? c)))

/** Java properties: `key=value` with `\` escapes; a `\` at the end of a line goes on in the next. */
export function readProperties(text: string): Map<string, string> {
  const props = new Map<string, string>()
  let parts: string[] = []
  const lines = text.split(/\r\n|\r|\n/)
  for (const [n, line] of lines.entries()) {
    const part = line.trimStart()
    if (!parts.length && /^[#!]/.test(part)) continue
    let slashes = 0
    while (part[part.length - 1 - slashes] === '\\') slashes++
    parts.push(slashes % 2 ? part.slice(0, -1) : part)
    if (slashes % 2 && n + 1 < lines.length) continue
    const whole = parts.join('')
    parts = []
    let at = 0
    while (at < whole.length && whole[at] !== '=' && whole[at] !== ':') at += whole[at] === '\\' ? 2 : 1
    if (at < whole.length) props.set(unescape(whole.slice(0, at)), unescape(whole.slice(at + 1)))
  }
  return props
}

/** The pins with a signal, in order. */
function readPins(props: ReadonlyMap<string, string>): [pin: string, setup: PinSetup][] {
  const pins = new Map<string, PinSetup>()
  for (const [key, value] of props) {
    // The name may be `PC14-OSC32_IN` or `OSC_IN (PD0)`; `VP_…` are functions without a pin.
    const [, pin, inBrackets, field] = /^(?:(P[A-Z]\d{1,2})\b.*|(?!VP_).*\((P[A-Z]\d{1,2})\))\.(Signal|Mode|GPIO_Label)$/.exec(key) ?? []
    const name = pin ?? inBrackets
    if (!name) continue
    let setup = pins.get(name)
    if (!setup) pins.set(name, (setup = { signal: null, mode: null, label: null }))
    setup[field === 'Signal' ? 'signal' : field === 'Mode' ? 'mode' : 'label'] = value || null
  }
  return [...pins].filter(([, setup]) => setup.signal).sort(([a], [b]) => byReference(a, b))
}

/** `SDA` of the peripheral `I2C1` for the signal `I2C1_SDA`; `DM` of `USB_OTG_FS` for `USB_OTG_FS_DM`. */
export function splitSignal(signal: string): [peripheral: string, fn: string] {
  const s = signal.replace(/^S_/, '')
  const [, peripheral, fn] = /^(USB_OTG_(?:FS|HS)|USB_DRD_FS|USB_OTG|[A-Z][A-Z0-9]*)(?:_(.*))?$/.exec(s) ?? []
  return peripheral ? [peripheral, fn ?? ''] : [s, '']
}

/** A signal several functions share is a name of its own (`ADCx_IN5`, `GPXTI13`); `SH.<name>.0` says what it is used for. */
function usedSignal(signal: string, props: ReadonlyMap<string, string>): string {
  const shared = props.get(`SH.${signal}.0`)?.split(',')[0]
  return shared || signal.replace(/^GPXTI/, 'GPIO_EXTI')
}

interface Gpio {
  pin: string
  dir: PinDir
  label: string | null
}

interface SortedPins {
  peripherals: Map<string, Peripheral>
  gpios: Gpio[]
  /** `HSE` / `LSE` → how it is driven. */
  oscillators: Map<string, string | null>
}

function sortPins(pins: readonly [string, PinSetup][], props: ReadonlyMap<string, string>): SortedPins {
  const out: SortedPins = { peripherals: new Map(), gpios: [], oscillators: new Map() }
  const pwm = pwmTimers(props)
  for (const [pin, { signal: written, mode, label }] of pins) {
    const signal = usedSignal(written!, props)
    const [name, fn] = splitSignal(signal)
    const oscillator = name === 'RCC' ? /^OSC(32)?_(IN|OUT)$/.exec(fn) : null
    if (name === 'GPIO') out.gpios.push({ pin, dir: /^Output/.test(fn) ? 'out' : /^Analog/.test(fn) ? 'analog' : 'in', label })
    else if (oscillator) {
      const which = oscillator[1] ? 'LSE' : 'HSE'
      out.oscillators.set(which, mode ?? out.oscillators.get(which) ?? null)
    } else {
      let peripheral = out.peripherals.get(name)
      if (!peripheral) out.peripherals.set(name, (peripheral = { bus: busOf(name, fn, pwm), functions: [] }))
      peripheral.functions.push(`${fn || signal}=${pin}${label ? ` (${label})` : ''}`)
    }
  }
  // The crystal of the main clock first.
  out.oscillators = new Map([...out.oscillators].sort(([a], [b]) => (a < b ? -1 : 1)))
  return out
}

/** Timers with a channel set to PWM. */
function pwmTimers(props: ReadonlyMap<string, string>): Set<string> {
  const timers = new Set<string>()
  for (const [key, value] of props) {
    const text = `${key}=${value}`
    if (/pwm/i.test(text)) for (const [timer] of text.matchAll(/(?<![A-Za-z0-9])(LP|HR)?TIM\d*(?=[._\s=,]|$)/g)) timers.add(timer)
  }
  return timers
}

const TIMER = /^(LP|HR)?TIM\d*$/
const ANALOG = /^(DAC|COMP|OPAMP|VREFBUF)\d*$/

const BUSES: readonly (readonly [bus: string, peripheral: RegExp])[] = [
  ['I2C', /^(FMP)?I2C\d*$/],
  ['I2S', /^(I2S|SAI)\d*$/],
  ['SPI', /^(SPI|QUADSPI|OCTOSPI)/],
  ['UART', /^(LP)?US?ART\d*$/],
  ['CAN', /^(FD)?CAN\d*$/],
  ['USB', /^USB/],
  ['SDIO', /^(SDMMC|SDIO)/],
  ['Ethernet', /^ETH/],
  ['ADC', /^ADC\d*$/],
  ['clock', /^RCC$/],
]

function busOf(peripheral: string, fn: string, pwm: ReadonlySet<string>): string {
  if (/^(SYS|DEBUG)$/.test(peripheral)) return /^(J|SW|TRACE)/.test(fn) ? 'SWD/JTAG' : 'GPIO'
  if (TIMER.test(peripheral)) return pwm.has(peripheral) ? 'PWM' : 'other'
  return BUSES.find(([, pattern]) => pattern.test(peripheral))?.[0] ?? 'other'
}

/** Buses with something on the other end, which the file does not name. */
const EXTERNAL = new Set(['I2C', 'SPI', 'UART', 'CAN', 'USB', 'SDIO', 'Ethernet', 'I2S', 'SWD/JTAG', 'other'])

/** Draws the peripherals; how many unnamed devices were added. */
function addPeripherals(board: BoardDrawing, peripherals: ReadonlyMap<string, Peripheral>, labels: Labels): number {
  let placeholders = 0
  for (const [name, { bus, functions }] of peripherals) {
    const dir: PinDir = bus === 'ADC' || ANALOG.test(name) ? 'analog' : bus === 'PWM' ? 'out' : 'io'
    if (!EXTERNAL.has(bus) || ANALOG.test(name) || TIMER.test(name)) {
      board.pin(MCU, { name, dir, net: name })
      continue
    }
    const debug = bus === 'SWD/JTAG'
    const net = !debug ? name : functions.some((f) => /^JT(DI|DO|RST)/.test(f)) ? 'JTAG' : 'SWD'
    const device = `dev_${name}`
    board.part(device, { label: labels.unknown_device(net), kind: debug ? 'debug' : 'other' })
    board.net(net, [{ part: MCU, pin: net, dir, driver: true }, { part: device, pin: debug || bus === 'other' ? net : bus, dir: 'io' }], { bus })
    placeholders++
  }
  return placeholders
}
