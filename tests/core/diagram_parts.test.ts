import { describe, expect, it } from 'vitest'
import {
  cdcCrossings, isGroundNet, isPowerNet, linesToPins, linesToPorts, pinBox, pinNames, pinsToLines, portsToLines, voltageOfNet,
} from '../../src/core/diagrams/hw'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll } from '../../src/core/diagrams/layout'
import type { Diagram, Node } from '../../src/core/diagrams/model'
import { family, formatCount, linesToParams, modelView, paramsText, paramsToLines, parseCount, repeatText, sumParams } from '../../src/core/diagrams/nn'
import { nodeSize, seedData } from '../../src/core/diagrams/size'
import { diagram, edge, node, scene } from './util/diagram'

describe('layers of a model', () => {
  const layer = (type: string, data: Node['data'] = {}): Node => node(type, 'layer', { layer: type, ...data })

  it.each([
    ['grid-3x3', ['nn.Conv2d', 'ConvTranspose1d', 'keras.layers.SeparableConv2D']],
    ['scan-eye', ['MultiheadAttention', 'nn.TransformerEncoderLayer', 'sdpa']],
    ['repeat', ['LSTM', 'BiGRU', 'ConvLSTM2D']],
    ['sliders-horizontal', ['BatchNorm2d', 'LayerNorm', 'RMSNorm']],
    ['zap', ['ReLU', 'ReLU6', 'nn.GELU', 'Softmax']],
    ['network', ['nn.Linear', 'Dense']],
    ['rows-3', ['Flatten', 'ZeroPadding2D', 'UpSampling2D', 'Normalization']],
    ['funnel', ['StandardScaler', 'sklearn.decomposition.PCA', 'OneHotEncoder']],
    ['target', ['LogisticRegression', 'XGBClassifier', 'svm.SVC', 'RandomForestRegressor', 'KMeans', 'LGBMRanker']],
    ['box', ['MyThing', 'mysvcs', '']],
  ])('%s: %j', (icon, types) => {
    for (const type of types) expect(family(layer(type)).icon, type).toBe(icon)
  })

  it('a block without a type is one of its own', () => {
    expect(family(node('b', 'block')).icon).toBe('layers')
  })

  it.each([[9408, '9.41K'], [11_689_512, '11.7M'], [175e9, '175B'], [999_950, '1M'], [999, '999'], [0, '0']])('%d parameters read %s', (n, text) => {
    expect(formatCount(n)).toBe(text)
  })

  it.each([['1.2M', 1_200_000], ['1,234,567', 1_234_567], ['12 k', 12_000], ['7B', 7e9], ['many', null], ['', null], ['-', null]])('%s is a count', (text, n) => {
    expect(parseCount(text)).toBe(n)
  })

  it('hyper-parameters go to text and back', () => {
    const params = { in_channels: 3, kernel_size: [3, 3], bias: false, name: 'conv1', groups: null }
    expect(linesToParams(paramsToLines(params))).toEqual(params)
    expect(linesToParams('a = "1"\nb: 1e-3\nc = 007x\n = 5')).toEqual({ a: '1', b: 0.001, c: '007x' })
    expect(linesToParams('\n')).toBeNull()
    expect(paramsText({ in_channels: 3, kernel_size: [3, 3], groups: null, mode: 'same' }, 3)).toBe('in=3 · k=(3, 3) · groups=? · +1')
  })

  it('add up, times the repeats of the blocks around them', () => {
    const count = (id: string, paramCount?: number | null): Node => node(id, 'layer', paramCount === undefined ? {} : { paramCount })
    const d: Diagram = diagram('nn-architecture', [count('stem', 100), node('stack', 'block', { repeat: 3, contains: ['a', 'inner'] }), node('inner', 'block', { repeat: 2, contains: ['b'] }), count('a', 10), count('b', 1)])
    expect(sumParams(d)).toEqual({ total: 136, unknown: 0, layers: 3, written: 3 })
    d.model = { totalParams: 136 }
    expect(modelView(d).mismatch).toBe(false)
    d.model.totalParams = 137
    expect(modelView(d).mismatch).toBe(true)
    // with a count that is not known no total can be wrong
    d.nodes[4]!.data.paramCount = null
    expect(modelView(d)).toMatchObject({ mismatch: false, counted: true })
    expect([repeatText(3), repeatText('N'), repeatText(1), repeatText(null)]).toEqual(['×3', '×N', null, null])
  })

  it('go down in one column, shortcuts beside them', () => {
    const d = arrangeAll(diagram('nn-architecture', ['a', 'b', 'c', 'd'].map((id) => layer(id)), [edge('a', 'b', 'forward'), edge('b', 'c', 'forward'), edge('c', 'd', 'forward'), edge('a', 'd', 'skip')]))
    expect(new Set(d.nodes.map((n) => n.position!.x)).size).toBe(1)
    const s = scene(d)
    expect(s.routes[3]!.curve).toBe(true)
    // the curve passes the boxes between its ends
    for (const id of ['b', 'c']) expect(s.boxes.get(id)!.r.x + s.boxes.get(id)!.r.w).toBeLessThan((s.routes[3]!.pts[0]!.x + 3 * s.routes[3]!.pts[1]!.x) / 4)
  })
})

describe('nets', () => {
  it('ground and rails are known by their names', () => {
    for (const net of ['GND', '/AGND', 'DGND', 'VSS', 'gnd']) expect(isGroundNet(net), net).toBe(true)
    for (const net of ['GNDX1', 'BACKGND_IRQ', 'SDA']) expect(isGroundNet(net), net).toBe(false)
    for (const net of ['+3V3', 'VBUS', '1V8', 'VCC', '5V']) expect(isPowerNet(net), net).toBe(true)
    for (const net of ['I2C1_SDA', 'RADIO_IRQ', 'GND']) expect(isPowerNet(net), net).toBe(false)
  })

  it.each([['+3V3', '3.3 V'], ['5V', '5 V'], ['3.3V', '3.3 V'], ['1V8', '1.8 V'], ['VBAT', null], ['SDA', null]])('%s has %s', (net, voltage) => {
    expect(voltageOfNet(net)).toBe(voltage)
  })
})

describe('pins and ports', () => {
  it('go to text and back', () => {
    const pins = 'PB7 io #43 I2C1_SDA\nVDD power\nGND gnd'
    expect(pinsToLines(linesToPins(pins)!)).toBe(pins)
    const ports = linesToPorts('S_AXI in 32 AXI4-Lite\nclk in clock\ndone out')!
    expect(ports.map((p) => p.name)).toEqual(['S_AXI', 'clk', 'done'])
    expect(linesToPorts(portsToLines(ports))).toEqual(ports)
    expect(linesToPins(' \n')).toBeNull()
  })

  it('power is on top, ground at the bottom, and the box has room for all', () => {
    const n = node('u', 'part', { pins: linesToPins('PB7 io #43 I2C1_SDA\nVDD power\nGND gnd\nRX in\nTX out') })
    const { pins, w, h } = pinBox(n)
    const side = (name: string): string => pins.find((p) => p.name === name)!.side
    expect(['VDD', 'GND', 'RX', 'TX'].map(side)).toEqual(['t', 'b', 'l', 'r'])
    expect(pinNames(n)).toHaveLength(5)
    expect(nodeSize(n)).toEqual({ w, h })
    for (const p of pins) expect(p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h, p.name).toBe(true)
  })
})

it('a signal between two clock domains is a crossing', () => {
  const block = (id: string, clockDomain?: string): Node => node(id, 'ip', { clockDomain })
  const d = diagram('fpga-block', [block('a', 'sys'), block('b', 'video'), block('c', 'sys'), block('d')], [edge('a', 'b', 'signal', { cdc: 'async FIFO' }), edge('b', 'c', 'signal'), edge('a', 'c', 'signal'), edge('a', 'd', 'signal'), edge('a', 'b', 'clock', {}, { id: 'clk' })])
  expect([...cdcCrossings(d)].map(([id, c]) => [id, c.sync])).toEqual([['a-b', 'async FIFO'], ['b-c', null]])
})

it('new nodes of every type start with fields their form can show, and a size', () => {
  for (const kind of Kind.all()) {
    for (const type of Kind.rules(kind).nodes) {
      const n = node('n', type)
      seedData(n)
      const { w, h } = nodeSize(n)
      expect(w > 0 && h > 0 && Number.isFinite(w * h), type).toBe(true)
    }
  }
})
