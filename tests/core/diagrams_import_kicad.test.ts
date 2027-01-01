import { describe, expect, it } from 'vitest'
import { parseNetlist } from '../../src/core/diagrams/import/kicad_netlist'
import { byReference, parseSchematic } from '../../src/core/diagrams/import/kicad_schematic'
import { busOfNet, isPassive, packageOf, partKind, partNumberOf, pinDir } from '../../src/core/diagrams/import/part_names'
import type { Draft } from '../../src/core/diagrams/import/types'
import type { Pin } from '../../src/core/diagrams/model'
import { within } from '../limits'

const pins = (d: Draft, id: string): Pin[] => d.diagram.nodes.find((n) => n.id === id)!.data.pins ?? []
const nets = (d: Draft): string[] => d.diagram.edges.map((e) => `${e.data.net}: ${e.source}.${e.data.sourcePin} > ${e.target}.${e.data.targetPin}`)
const labels = (d: Draft): string[] => d.diagram.nodes.map((n) => n.label)

describe('names of parts and nets', () => {
  it.each([
    ['U3', 'MCU_ST_STM32F1', '', 'mcu'],
    ['U4', '', 'AMS1117-3.3', 'regulator'],
    ['J1', 'Connector', 'Tag-Connect SWD', 'debug'],
    ['J2', '', 'USB_C', 'connector'],
    ['D1', '', 'TVS diode', 'protection'],
    ['D2', 'Device', 'LED', 'other'],
    ['X9', 'MCU_X', '', 'crystal'],
    ['U5', '', '', 'other'],
  ])('%s of %s (%s) is %s', (reference, library, text, kind) => expect(partKind(reference, library, text)).toBe(kind))

  it.each([['I2C1_SDA', 'I2C'], ['+3V3', 'power'], ['SPI2_SCK', 'SPI'], ['swdio', 'SWD/JTAG'], ['USB_DP', 'USB'], ['LED1', 'GPIO'], ['X1', 'other']])('net %s is %s', (net, bus) => expect(busOfNet(net)).toBe(bus))

  it.each([
    ['input', 'SENSE', 'ADC1', 'analog'],
    ['input', 'X', 'A', 'in'],
    ['output+no_connect', 'X', 'A', 'out'],
    ['passive', '+3V3', 'A', 'power'],
    ['passive', '/GND', 'A', 'gnd'],
    ['bidirectional', 'X', 'VSSA', 'gnd'],
    ['no_connect', 'X', 'A', null],
    [null, 'X', 'A', 'io'],
  ])('a pin of type %s on %s named %s is %s', (type, net, name, dir) => expect(pinDir(type, net, name)).toBe(dir))

  it('reads packages, part numbers and passives', () => {
    expect(packageOf('Package_QFP:LQFP-48_7x7mm_P0.5mm')).toBe('LQFP-48')
    expect(packageOf('Connector:USB_C_Receptacle')).toBe('USB_C')
    expect(packageOf(null)).toBeNull()
    expect(['STM32F103C8Tx', '10k', '8MHz', 'Conn_01x04', 'LED'].map(partNumberOf)).toEqual(['STM32F103C8Tx', '10k', null, null, null])
    expect(['R12', 'U1', 'FB2', 'RP1'].map(isPassive)).toEqual([true, false, true, false])
    expect(['U10', 'U2', 'J1', 'U2A'].sort(byReference)).toEqual(['J1', 'U2', 'U2A', 'U10'])
  })
})

describe('KiCad netlists', () => {
  it('draws parts and nets, counts passives, keeps ground to the pins', async () => {
    const d = (await parseNetlist(`(export (version "E")
      (components
        (comp (ref "U1") (value "STM32F103C8Tx") (footprint "Package_QFP:LQFP-48_7x7mm_P0.5mm") (libsource (lib "MCU_ST_STM32F1") (part "STM32F103C8Tx")))
        (comp (ref "U2") (value "BME280") (libsource (lib "Sensor") (part "BME280") (description "A \\"nice\\" sensor")))
        (comp (ref "R1") (value "10k")))
      (libparts (libpart (lib "Sensor") (part "BME280") (pins (pin (num "4") (name "SDA") (type "bidirectional")))))
      (nets
        (net (code "1") (name "/I2C1_SDA") (node (ref "U1") (pin "43") (pinfunction "PB7") (pintype "bidirectional")) (node (ref "U2") (pin "4")) (node (ref "R1") (pin "1")))
        (net (code "2") (name "unconnected-(U1-Pad3)") (node (ref "U1") (pin "3")))
        (net (code "3") (name "GND") (node (ref "U1") (pin "8") (pinfunction "VSS") (pintype "power_in")) (node (ref "U2") (pin "1") (pinfunction "GND") (pintype "power_in")))))`))!
    expect([d.items, d.omitted, d.links]).toEqual([2, 1, 1])
    expect(nets(d)).toEqual(['I2C1_SDA: U1.PB7 > U2.SDA'])
    expect(d.diagram.edges[0]!.data.bus).toBe('I2C')
    expect(d.diagram.nodes[0]!.data).toMatchObject({ package: 'LQFP-48', part: 'mcu', partNumber: 'STM32F103C8Tx' })
    expect(d.diagram.nodes[1]!.description).toBe('A "nice" sensor')
    expect(pins(d, 'U1').map((p) => [p.name, p.number, p.dir, p.net])).toEqual([['PB7', '43', 'io', 'I2C1_SDA'], ['VSS', '8', 'gnd', 'GND']])
  })

  it('tells nets of one name on two sheets apart, and frames the sheets', async () => {
    const comp = (ref: string, sheet: string): string => `(comp (ref "${ref}") (value "X") (sheetpath (names "${sheet}")))`
    const net = (name: string, a: string, b: string): string => `(net (name "${name}") (node (ref "${a}") (pin "1")) (node (ref "${b}") (pin "1")))`
    const d = (await parseNetlist(`(export (components ${comp('U1', '/A/')} ${comp('U2', '/A/')} ${comp('U3', '/B/C/')} ${comp('U4', '/B/C/')}) (nets ${net('/A/SDA', 'U1', 'U2')} ${net('/B/SDA', 'U3', 'U4')}))`))!
    expect(nets(d)).toEqual(['A/SDA: U1.1 > U2.1', 'B/SDA: U3.1 > U4.1'])
    expect(d.links).toBe(2)
    expect(d.diagram.nodes.filter((n) => n.type === 'zone').map((n) => [n.label, n.data.contains])).toEqual([['A', ['U1', 'U2']], ['C', ['U3', 'U4']]])
  })

  it('puts the driver first and the voltage on supplies', async () => {
    const d = (await parseNetlist(`(export (components (comp (ref "J1") (value "Conn")) (comp (ref "U1") (value "AMS1117")) (comp (ref "U2") (value "ESP32")))
      (nets (net (name "+3V3") (node (ref "J1") (pin "1") (pintype "passive")) (node (ref "U1") (pin "2") (pinfunction "VO") (pintype "power_out")) (node (ref "U2") (pin "2") (pintype "power_in")))
      (net (name "EN") (node (ref "J1") (pin "2") (pintype "passive")) (node (ref "U2") (pin "3") (pintype "input")))))`))!
    expect(nets(d)).toEqual(['+3V3: U1.VO > J1.1', '+3V3: U1.VO > U2.2', 'EN: U2.3 > J1.2'])
    expect(d.diagram.edges[0]!.data).toMatchObject({ bus: 'power', voltage: '3.3 V' })
  })

  it.each(['', '(export)', '(export (components (comp (ref "R1"))))', '(export (components (comp (ref "U1")))'])('gives null for %s', async (text) => expect(await parseNetlist(text)).toBeNull())
})

describe('KiCad schematics', () => {
  /** A part with one pin 5 mm to its left. */
  const library = `(lib_symbols
    (symbol "MCU:X" (symbol "X_1_1" (pin bidirectional line (at -5 0 0) (length 2) (name "PA0") (number "1"))))
    (symbol "Sensor:Y" (symbol "Y_1_1" (pin input line (at 5 0 180) (length 2) (name "OUT") (number "2")) (pin power_in line (at 5 10 180) (hide yes) (name "VCC") (number "3"))))
    (symbol "power:VCC" (power) (symbol "VCC_0_1" (pin power_in line (at 0 0 0) (name "VCC") (number "1")))))`
  const part = (id: string, reference: string, at: string, more = ''): string => `(symbol (lib_id "${id}") (at ${at}) ${more} (unit 1) (property "Reference" "${reference}") (property "Value" "V${reference}"))`
  const wire = (...points: string[]): string => `(wire (pts ${points.map((p) => `(xy ${p})`).join(' ')}))`
  const schematic = async (...items: string[]): Promise<Draft> => (await parseSchematic(`(kicad_sch (version 20231120) ${library} ${items.join('\n')})`))!

  it('joins pins by wires, and names the net by its label', async () => {
    const d = await schematic(part('MCU:X', 'U1', '100 100 0'), part('Sensor:Y', 'U2', '50 100 0'), wire('55 100', '95 100'), '(label "SENSE" (at 70 100 0))')
    expect(d.items).toBe(2)
    expect(nets(d)).toEqual(['SENSE: U1.PA0 > U2.OUT'])
  })

  it.each([
    ['0', '95 100'],
    ['90', '100 105'],
    ['180', '105 100'],
    ['270', '100 95'],
    ['0) (mirror y', '105 100'],
    ['90) (mirror x', '100 95'],
  ])('places the pin of a part turned by %s at %s', async (angle, at) => {
    const d = await schematic(part('MCU:X', 'U1', `100 100 ${angle}`), part('Sensor:Y', 'U2', '50 100 0'), wire('55 100', '55 150', at))
    expect(nets(d)).toEqual(['Net-(U1-PA0): U1.PA0 > U2.OUT'])
  })

  it('joins a pin in the middle of a straight or slanted wire', async () => {
    const straight = await schematic(part('MCU:X', 'U1', '100 100 0'), part('Sensor:Y', 'U2', '50 100 0'), wire('55 100', '200 100'))
    const slanted = await schematic(part('MCU:X', 'U1', '100 100 0'), part('Sensor:Y', 'U2', '50 60 0'), wire('55 60', '135 140'))
    expect([nets(straight), nets(slanted)]).toEqual([['Net-(U1-PA0): U1.PA0 > U2.OUT'], ['Net-(U1-PA0): U1.PA0 > U2.OUT']])
  })

  it('joins supplies by name, leaves out what is marked not connected', async () => {
    const d = await schematic(
      part('MCU:X', 'U1', '100 100 0'), part('Sensor:Y', 'U2', '50 100 0'),
      '(symbol (lib_id "power:VCC") (at 95 100 0) (property "Reference" "#PWR01") (property "Value" "VCC"))',
      '(no_connect (at 55 100))'
    )
    expect(nets(d)).toEqual(['VCC: U1.PA0 > U2.VCC'])
    expect(pins(d, 'U2').map((p) => p.name)).toEqual(['VCC'])
  })

  it('follows hierarchical sheets in any order of the files', async () => {
    const root = `(kicad_sch ${library} ${part('MCU:X', 'U1', '100 100 0')} (sheet (at 0 0) (uuid "s1") (property "Sheetname" "Sensors") (property "Sheetfile" "s.kicad_sch") (pin "DATA" input (at 95 100 0)))
      (sheet (at 9 9) (uuid "s2") (property "Sheetname" "Gone") (property "Sheetfile" "g.kicad_sch")))`
    const child = `(kicad_sch ${library} (symbol (lib_id "Sensor:Y") (at 50 100 0) (unit 1) (property "Reference" "U?") (property "Value" "BME280") (instances (project "p" (path "/r/s1" (reference "U7")))))
      ${wire('55 100', '60 100')} (hierarchical_label "DATA" (at 60 100 0)))`
    for (const text of [`${root}\n${child}`, `${child}\n${root}`]) {
      const d = (await parseSchematic(text))!
      expect(nets(d)).toEqual(['DATA: U1.PA0 > U7.OUT'])
      expect(labels(d)).toEqual(['U1', 'U7', 'Sensors'])
      expect(d.warnings).toEqual([{ code: 'sheetMissing', n: null, name: 'Gone (g.kicad_sch)' }])
    }
  })

  it('says what it could not read', async () => {
    const d = (await parseSchematic(`(kicad_sch ${library} (bus (pts)) ${part('MCU:X', 'U1', '1 1 0')} ${part('No:Such', 'U2', '9 9 0')}`))!
    expect(d.warnings.map((w) => [w.code, w.n])).toEqual([['unbalanced', null], ['busesIgnored', 1], ['noLibSymbols', 1]])
    expect(d.items).toBe(2)
    expect(await parseSchematic('(kicad_sch)')).toBeNull()
    expect(await parseSchematic('('.repeat(1000))).toBeNull()
  })

  it('reads a big sheet with many wires on one line', async () => {
    const parts = Array.from({ length: 3000 }, (_, i) => part('MCU:X', `U${i}`, `${i * 10} 100 0`))
    const wires = Array.from({ length: 3000 }, (_, i) => wire(`${i * 10 - 5} 100`, `${i * 10 + 5} 100`))
    const start = performance.now()
    const d = await schematic(...parts, ...wires)
    expect([d.items, d.diagram.edges.length, d.warnings]).toEqual([3000, 2999, []])
    expect(performance.now() - start).toBeLessThan(within(2000))
  })
})
