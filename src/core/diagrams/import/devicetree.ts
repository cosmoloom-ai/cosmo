import { BoardDrawing } from './board'
import { Devicetree, type DtNode } from './devicetree_nodes'
import { type PinDir, partKind } from './part_names'
import { type Draft, type Warning, warning } from './types'

/**
 * Devicetree source (Zephyr / Linux `.dts`, `.dtsi`, `.overlay`) → a board drawing: the processor with a pin per enabled bus controller,
 * the enabled devices on each bus, their GPIO lines, LEDs and buttons, and the supplies. Null when there is nothing to draw.
 */
export async function parseDevicetree(text: string): Promise<Draft | null> {
  if (!/[{};]/.test(text)) return null
  return new BoardReader(await Devicetree.read(text), text).draw()
}

const SOC = 'SOC'

const BUSES: readonly (readonly [bus: string, name: RegExp])[] = [
  ['I2C', /(^|[^a-z])(i2c|twim?|fmpi2c|lpi2c)([^a-z]|$)|i2c\d|twim?\d/],
  ['I2S', /(^|[^a-z])(i2s|sai)([^a-z]|$)|i2s\d|sai\d/],
  ['SPI', /(^|[^a-z])(spi|spim|spis|qspi|ospi|lpspi|ecspi|quadspi|octospi)([^a-z]|$)|spi\d|spim\d/],
  ['UART', /serial|uart|usart|lpuart|uarte|lpsci/],
  ['CAN', /(^|[^a-z])(can|fdcan|mcan|flexcan)([^a-z]|$)|can\d|fdcan\d/],
  ['USB', /usb|otg|ehci|xhci|ohci|udc|dwc[23]/],
  ['SDIO', /sdmmc|sdhc|sdhci|usdhc|(^|[^a-z])mmc|sdio/],
  ['Ethernet', /ethernet|(^|[^a-z])eth\d*([^a-z]|$)|mdio|gmac|emac|(^|[^a-z])fec([^a-z]|$)/],
  ['ADC', /(^|[^a-z])(adc|saadc)([^a-z]|$)|adc\d/],
  ['PWM', /(^|[^a-z])pwm([^a-z]|$)|pwm\d/],
]
const NO_BUS = /^(pinctrl|pin-controller|gpio|clocks?|rcc|cpus?|memory|chosen|aliases|leds|keys|buttons|regulators?|reserved-memory)$/

/** The bus a controller drives, from its name, its label or what it is compatible with. */
function busOf(node: DtNode): string | null {
  const name = node.base.toLowerCase()
  if (NO_BUS.test(name)) return null
  for (const text of [name, node.labels[0]?.toLowerCase() ?? '', node.texts('compatible').join(' ').toLowerCase()]) {
    const bus = BUSES.find(([, pattern]) => pattern.test(text))
    if (bus) return bus[0]
  }
  return null
}

/** `BME280` of `bosch,bme280`; null for a generic one (`fixed-regulator`, `jedec,spi-nor`). */
export function partNumberOf(compatible: string | undefined): string | null {
  const [, vendor, model] = /^([a-z0-9-]+),(.+)$/i.exec(compatible ?? '') ?? []
  if (!vendor || !model || /^(jedec|zephyr|linux|generic|simple|gpio|pwm|fixed|sd|mmc|regulator|arm|riscv|usb|ethernet-phy|nordic-nrf)$/i.test(vendor)) return null
  return /^[a-z]{1,8}\d[a-z0-9-]*$/i.test(model) && !/^(nrf|stm32)-/i.test(model) ? model.toUpperCase() : null
}

/** A whole number as written in a cell: `0x76`, `(5)`. */
function numberOf(cell: string | null | undefined): number | null {
  const [, digits] = /^\(?\s*(0x[\da-f]+|\d+)\s*\)?$/i.exec(cell ?? '') ?? []
  return digits === undefined ? null : Number(digits)
}

interface Regulator {
  part: string
  pin: string
  net: string
  voltage: string | null
}

class BoardReader {
  private board = new BoardDrawing()
  private nodes: DtNode[]
  /** Devices drawn → their part. */
  private devices = new Map<DtNode, string>()
  private controllers = new Set<DtNode>()
  private pinLines: string[] = []
  private pinsUnresolved = 0

  constructor(
    private tree: Devicetree,
    private text: string
  ) {
    this.nodes = [...tree.root.all()]
  }

  draw(): Draft | null {
    const name = this.processor()
    for (const [controller, bus] of this.busControllers()) this.controller(controller, bus)
    for (const [device, part] of this.devices) this.gpioLines(device, part)
    this.ledsAndButtons()
    this.supplies()
    if (this.pinLines.length) this.board.describe(SOC, this.pinLines)
    if (this.board.size < 2 && !this.board.pinCount(SOC)) return null
    return this.board.finish(name, this.warnings())
  }

  private warnings(): Warning[] {
    const { includes, unknown, tooDeep, errorLine } = this.tree
    return [
      ...(includes ? [warning('includesSkipped', includes)] : []),
      ...unknown.map((target) => warning('labelUnresolved', null, `&${target}`)),
      ...(tooDeep ? [warning('tooDeep', tooDeep)] : []),
      ...(errorLine ? [warning('syntaxAt', errorLine)] : []),
      ...(this.pinsUnresolved ? [warning('pinsUnresolved', this.pinsUnresolved)] : []),
    ]
  }

  /** Draws the SoC or microcontroller; the board's name. */
  private processor(): string {
    const { root } = this.tree
    const compatible = root.texts('compatible')
    const soc = [...root.children.values()].find((n) => n.base === 'soc')?.texts('compatible').filter((c) => c !== 'simple-bus') ?? []
    const partNumber = partNumberOf(soc[0]) ?? partNumberOf(compatible.at(-1))
    const model = root.text('model')
    this.board.part(SOC, {
      label: partNumber ?? model ?? 'SoC',
      description: [model, compatible.join(', ')].filter(Boolean).join('\n'),
      kind: this.processorKind([partNumber, ...soc].join(' ')),
      partNumber,
    })
    return model ?? compatible[0] ?? partNumber ?? 'devicetree'
  }

  private processorKind(text: string): string {
    const cpu = this.nodes.find((n) => n.base === 'cpu' && n.parent?.base === 'cpus')?.texts('compatible').join(' ') ?? ''
    if (/cortex-m|riscv.*32|zephyr/i.test(`${cpu} ${this.text.slice(0, 20_000)}`)) return 'mcu'
    if (/cortex-a|armv8|aarch64|arm64|riscv.*64/i.test(cpu)) return 'soc'
    return partKind('', '', text) === 'mcu' ? 'mcu' : 'other'
  }

  // ---- buses ---------------------------------------------------------------

  /** The controllers in use: switched on, or with devices, or changed by an overlay whose board was not pasted. */
  private *busControllers(from = this.tree.root): Generator<[DtNode, string]> {
    for (const node of from.children.values()) {
      if (!node.enabled) continue
      const bus = busOf(node)
      if (!bus) yield* this.busControllers(node)
      else if (node.props.has('status') || node.assumed || devicesOf(node).length) yield [node, bus]
    }
  }

  private controller(node: DtNode, bus: string): void {
    this.controllers.add(node)
    const pin = node.label
    const pins = node.references('pinctrl-0').flatMap(([group]) => this.pinsOfGroup(group))
    if (pins.length) this.pinLines.push(`${pin}: ${pins.join(', ')}`)
    const dir: PinDir = bus === 'ADC' ? 'analog' : bus === 'PWM' ? 'out' : 'io'
    const devices = devicesOf(node)
    if (!devices.length) this.board.pin(SOC, { name: pin, dir, net: pin })
    const selects = node.references('cs-gpios')
    for (const device of devices) {
      const ends = [{ part: SOC, pin, dir, driver: true }, { part: this.device(device, bus), pin: bus, dir }]
      this.board.net(pin, ends, { bus, address: addressOf(device, bus, selects) })
    }
  }

  /** The pins of a pin control group, from its name (`i2c1_scl_pb6`) or the macros in it. */
  private pinsOfGroup(group: string): string[] {
    const [, port, number] = /_(p[a-z])(\d{1,2})$/i.exec(group) ?? []
    const pins = new Set<string>(port ? [`${port.toUpperCase()}${number}`] : [])
    if (!port) {
      for (const node of this.tree.labels.get(group)?.all() ?? []) {
        for (const cell of [...node.props.values()].flat().flatMap((v) => (typeof v === 'string' ? [] : v))) {
          const pin = pinOfMacro(cell)
          if (pin) pins.add(pin)
        }
      }
    }
    if (!pins.size) this.pinsUnresolved++
    return [...pins]
  }

  private device(node: DtNode, bus: string): string {
    const compatible = node.texts('compatible')
    const text = [...compatible, node.base, node.label].join(' ')
    const memory = /spi-nor|nor-flash|nand|eeprom|at24|sram|mmc-spi|sd-card|sdmmc-disk/i.test(text)
    const kind = memory ? 'memory' : bus === 'Ethernet' && /phy/i.test(text) ? 'transceiver' : partKind('', '', text)
    const part = `dev${this.devices.size + 1}_${node.label}`
    this.board.part(part, { label: node.label, description: compatible.join(', '), kind, partNumber: partNumberOf(compatible[0]) })
    this.devices.set(node, part)
    return part
  }

  // ---- single lines --------------------------------------------------------

  /** Interrupt, reset and enable lines: `int-gpios = <&gpioa 3 0>`. */
  private gpioLines(device: DtNode, part: string): void {
    for (const prop of device.props.keys()) {
      const what = /^(.+)-gpios?$/.exec(prop)?.[1]
      if (!what || what === 'cs') continue
      const fromDevice = /int|irq|dio|drdy|ready|alert|busy|wake/i.test(what)
      const lines = device.references(prop)
      for (const [k, line] of lines.entries()) {
        const pin = lines.length > 1 ? `${what}${k}` : what
        const own = { part: SOC, pin: gpio(line), number: null, dir: 'io', driver: !fromDevice } as const
        this.board.net(`${device.label}_${pin}`, [own, { part, pin, dir: fromDevice ? 'out' : 'in', driver: fromDevice }], { bus: 'GPIO' })
      }
    }
  }

  private ledsAndButtons(): void {
    for (const node of this.nodes) {
      const compatible = node.texts('compatible').join(' ')
      const leds = /(gpio|pwm)-leds/.test(compatible)
      if (!node.enabled || (!leds && !/gpio-keys/.test(compatible))) continue
      for (const child of node.children.values()) {
        const line = child.references('gpios')[0] ?? child.references('pwms')[0]
        if (child.enabled && line) this.board.pin(SOC, { name: gpio(line), number: null, dir: leds ? 'out' : 'in', net: child.text('label') ?? child.label })
      }
    }
  }

  // ---- supplies ------------------------------------------------------------

  private supplies(): void {
    const regulators = new Map<DtNode, Regulator>()
    for (const node of this.nodes) {
      const own = node.texts('compatible').some((c) => /^regulator-(fixed|gpio)/.test(c))
      if (node.enabled && (own || node.props.has('regulator-min-microvolt'))) regulators.set(node, this.regulator(node))
    }
    for (const node of this.nodes) {
      if (!node.enabled) continue
      for (const prop of node.props.keys()) {
        const pin = /^(.+)-supply$/.exec(prop)?.[1]
        const source = pin && regulators.get(this.tree.labels.get(node.references(prop)[0]?.[0] ?? '')!)
        const consumer = this.devices.get(node) ?? regulators.get(node)?.part ?? (this.controllers.has(node) ? SOC : null)
        if (!pin || !source || !consumer || consumer === source.part) continue
        const ends = [{ part: source.part, pin: source.pin, dir: 'power', driver: true }, { part: consumer, pin, dir: 'power' }] as const
        this.board.net(source.net, ends, { bus: 'power', voltage: source.voltage })
      }
    }
  }

  /** A regulator of its own is a part; one inside a drawn device (a PMIC) is a pin of that. */
  private regulator(node: DtNode): Regulator {
    const [min, max] = [numberOf(node.cell('regulator-min-microvolt')), numberOf(node.cell('regulator-max-microvolt'))]
    const voltage = min !== null && (max === null || max === min) ? `${Math.round(min / 1000) / 1000} V` : null
    const net = node.text('regulator-name') ?? node.label
    for (let owner = node.parent; owner; owner = owner.parent) {
      const part = this.devices.get(owner)
      if (part) return { part, pin: net, net, voltage }
    }
    const part = `reg_${node.label}`
    this.board.part(part, { label: net, kind: 'regulator', voltage })
    return { part, pin: 'OUT', net, voltage }
  }
}

const devicesOf = (node: DtNode): DtNode[] => [...node.children.values()].filter((n) => n.enabled && n.texts('compatible').length > 0)

/** `gpioa.3` of `&gpioa 3 GPIO_ACTIVE_LOW`. */
const gpio = ([port, pin = '?']: readonly string[]): string => `${port}.${pin}`

/** The address of a device on its bus; for SPI how it is selected. */
function addressOf(device: DtNode, bus: string, selects: readonly (readonly string[])[]): string | null {
  const reg = device.cell('reg')
  if (reg === null) return null
  const n = numberOf(reg)
  if (bus === 'I2C') return n === null ? reg : `0x${n.toString(16)}`
  if (bus !== 'SPI') return reg
  const [port, pin = '?'] = selects[n ?? -1] ?? []
  return port ? `CS: ${port} ${pin}` : `CS${n ?? reg}`
}

function pinOfMacro(cell: string): string | null {
  const st = /STM32_PINMUX\(\s*'([A-Z])'\s*,\s*(\d+)/.exec(cell)
  if (st) return `P${st[1]}${st[2]}`
  const nordic = /NRF_PSEL\(\s*\w+\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(cell)
  if (nordic) return `P${nordic[1]}.${nordic[2]!.padStart(2, '0')}`
  const espressif = /\b\w+_GPIO(\d+)\b/.exec(cell)
  return espressif ? `GPIO${espressif[1]}` : null
}
