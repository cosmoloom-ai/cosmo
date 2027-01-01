import { describe, expect, it } from 'vitest'
import { parseQsys } from '../../src/core/diagrams/import/qsys'
import type { Draft } from '../../src/core/diagrams/import/types'
import { parseVivado } from '../../src/core/diagrams/import/vivado'
import type { Edge, Node } from '../../src/core/diagrams/model'
import { within } from '../limits'

const labels = { inputs: 'Inputs', outputs: 'Outputs', unknown_device: (bus: string) => bus }
const node = (d: Draft, id: string): Node => d.diagram.nodes.find((n) => n.id === id)!
const wire = (d: Draft, source: string, target: string, type = 'signal'): Edge => d.diagram.edges.find((e) => e.source === source && e.target === target && e.type === type)!
const wires = (d: Draft): string[] => d.diagram.edges.map((e) => `${e.type} ${e.source}.${e.data.sourcePin} > ${e.target}.${e.data.targetPin}`)

describe('Vivado block designs', () => {
  const axi = 'xilinx.com:interface:aximm:1.0'
  const vivado = async (design: object): Promise<Draft> => (await parseVivado(JSON.stringify({ design }), labels))!

  it('reads buses, clocks, frequencies and addresses', async () => {
    const d = await vivado({
      design_info: { name: 'dma_sys' },
      components: {
        ps: {
          vlnv: 'xilinx.com:ip:processing_system7:5.5',
          parameters: { PCW_FPGA0_PERIPHERAL_FREQMHZ: { value: '100' } },
          interface_ports: { M_AXI_GP0: { mode: 'Master', vlnv_bus_definition: axi } },
          ports: { FCLK_CLK0: { type: 'clk', direction: 'O' } },
        },
        dma: {
          vlnv: 'xilinx.com:ip:axi_dma:7.1',
          interface_ports: { S_AXI_LITE: { mode: 'Slave', vlnv_bus_definition: axi, parameters: { PROTOCOL: { value: 'AXI4LITE' }, DATA_WIDTH: '32' } } },
          ports: { s_axi_lite_aclk: { type: 'clk', direction: 'I' } },
        },
      },
      interface_nets: { ps_M_AXI_GP0: { interface_ports: ['ps/M_AXI_GP0', 'dma/S_AXI_LITE'] } },
      nets: { clk: { ports: ['ps/FCLK_CLK0', 'dma/s_axi_lite_aclk', 'gone/clk'] } },
      addressing: { '/ps': { address_spaces: { Data: { segments: { SEG: { address_block: '/dma/S_AXI_LITE/Reg', offset: '0x40400000', range: '64K' } } } } } },
    })
    expect([d.name, d.items, d.links]).toEqual(['dma_sys', 2, 2])
    expect(wire(d, 'ps', 'dma').data).toEqual({ net: 'ps_M_AXI_GP0', sourcePin: 'M_AXI_GP0', targetPin: 'S_AXI_LITE', iface: 'AXI4-Lite', width: 32, address: '0x40400000 (64K)' })
    expect(wire(d, 'ps', 'dma', 'clock').data).toMatchObject({ frequency: '100 MHz', clockDomain: 'clk' })
    expect(node(d, 'ps').data).toMatchObject({ ipType: 'processor', vendorIp: 'processing_system7', params: { PCW_FPGA0_PERIPHERAL_FREQMHZ: 100 } })
    expect(node(d, 'dma').data.clockDomain).toBe('clk')
    expect(d.warnings).toEqual([{ code: 'unresolvedEnds', n: 1, name: null }])
  })

  it('follows nets through hierarchies and frames them', async () => {
    const d = await vivado({
      ports: { sys_clk: { type: 'clk', direction: 'I', parameters: { FREQ_HZ: '125000000' } }, led: { direction: 'O', left: '3', right: '0' } },
      components: {
        io: {
          ports: { clk: { direction: 'I' }, out: { direction: 'O' } },
          components: {
            inner: { components: { pwm: { vlnv: 'user.org:module_ref:pwm:1.0' } }, nets: { c: { ports: ['clk', 'pwm/clk'] }, o: { ports: ['pwm/led_o', 'out'] } } },
          },
          nets: { c1: { ports: ['clk', 'inner/clk'] }, o1: { ports: ['inner/out', 'out'] } },
        },
      },
      nets: { sys_clk_1: { ports: ['sys_clk', 'io/clk'] }, led_1: { ports: ['io/out', 'led'] } },
    })
    expect(wires(d)).toEqual(['clock top_in.sys_clk > io_inner_pwm.clk', 'signal io_inner_pwm.led_o > top_out.led'])
    expect(wire(d, 'top_in', 'io_inner_pwm', 'clock').data).toMatchObject({ net: 'sys_clk_1', frequency: '125 MHz' })
    expect(wire(d, 'io_inner_pwm', 'top_out').data.width).toBe(4)
    expect(node(d, 'io_inner_pwm')).toMatchObject({ label: 'io/inner/pwm', data: { ipType: 'module' } })
    const frames = d.diagram.nodes.filter((n) => n.type === 'zone')
    expect(frames.map((n) => [n.id, n.label, n.data.contains])).toEqual([['hier-io', 'io', ['hier-io_inner']], ['hier-io_inner', 'io/inner', ['io_inner_pwm']]])
  })

  it('shows at most 40 parameters', async () => {
    const parameters = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`P${100 + i}`, { value: String(i) }]))
    const d = await vivado({ components: { ip: { vlnv: 'a:ip:thing:1.0', parameters } } })
    expect(Object.keys(node(d, 'ip').data.params!)).toHaveLength(40)
    expect(d.warnings).toEqual([{ code: 'paramsTruncated', n: 5, name: 'ip' }])
  })

  it.each(['', '{', '[]', '{"design": {}}', '{"design": {"components": []}}'])('gives null for %s', async (text) => {
    expect(await parseVivado(text, labels)).toBeNull()
  })
})

describe('Platform Designer systems', () => {
  const qsys = async (text: string): Promise<Draft> => (await parseQsys(text, labels))!

  it('reads modules, connections and exports', async () => {
    const d = await qsys(`<?xml version="1.0"?><!-- <module name="no" kind="x"/> --><system name="soc">
      <module name="clk_0" kind="clock_source" version="20.1" enabled="1"><parameter name="clockFrequency" value="50000000"/></module>
      <module name="cpu" kind="altera_nios2_gen2" enabled="1"><parameter name="note"><![CDATA[a < b]]></parameter></module>
      <module name="ram" kind="altera_avalon_onchip_memory2" enabled="1"/>
      <module name="off" kind="x" enabled="0"/>
      <connection kind="clock" start="clk_0.clk" end="cpu.clk"/>
      <connection kind="clock" start="clk_0.clk" end="ram.clk1"/>
      <connection kind="avalon" start="cpu.data_master" end="ram.s1"><parameter name="baseAddress" value="0x0000"/></connection>
      <connection kind="interrupt" start="cpu.irq" end="ram.irq_s"><parameter name="irqNumber" value="3"/></connection>
      <connection kind="clock" start="clk_0.clk" end="off.clk"/>
      <interface name="clk" internal="clk_0.clk_in" type="clock" dir="end"/>
      <interface name="pins" internal="ram.ext &amp; more" type="conduit" dir="end"/>
    </system>`)
    expect([d.name, d.items]).toEqual(['soc', 3])
    expect(wires(d)).toEqual([
      'clock clk_0.clk > cpu.clk',
      'clock clk_0.clk > ram.clk1',
      'signal cpu.data_master > ram.s1',
      'signal ram.irq_s > cpu.irq',
      'clock top_in.clk > clk_0.clk_in',
      'signal ram.ext & more > top_out.pins',
    ])
    expect(wire(d, 'cpu', 'ram').data).toMatchObject({ iface: 'Avalon-MM', address: '0x0000' })
    expect(wire(d, 'ram', 'cpu').label).toBe('IRQ 3')
    expect(wire(d, 'clk_0', 'cpu', 'clock').data.frequency).toBe('50 MHz')
    expect(node(d, 'cpu').data).toMatchObject({ clockDomain: 'clk_0.clk', ipType: 'processor', params: { note: 'a < b' } })
    expect(node(d, 'clk_0').description).toBe('clock_source 20.1')
    expect(d.warnings).toEqual([{ code: 'unresolvedEnds', n: 1, name: null }])
  })

  it('reads a part of a file', async () => {
    const d = await qsys('<system name="s"><module name="a" kind="pll"><parameter name="x" value="1"/>')
    expect([d.name, d.items, d.warnings[0]!.code]).toEqual(['s', 1, 'unbalanced'])
    expect(await parseQsys('<system name="s"></system>', labels)).toBeNull()
  })

  it('is done quickly with broken markup', async () => {
    const start = performance.now()
    for (const part of ['<!-- ', '<a "', '<module ', '<![CDATA[', '&#', '<a b="']) await parseQsys(`<system ${part.repeat(200_000)}`, labels)
    await parseQsys(`<system ${'a'.repeat(1_000_000)}>`, labels)
    expect(performance.now() - start).toBeLessThan(within(3000))
  })
})

describe('ids', () => {
  it('are never given twice, to blocks, frames or wires', async () => {
    const design = {
      components: { 'a/b': {}, 'a.b': {}, a_b: {}, 's-a_b-a_b-2': {}, top_in: {}, x: { components: { y: {} } }, 'hier-x': {} },
      ports: { p: { direction: 'I' } },
      nets: { n: { ports: ['p', 'a_b/i', 'a.b/i', 'top_in/i'] }, m: { ports: ['a_b/o', 'a.b/i2'] } },
    }
    const d = (await parseVivado(JSON.stringify({ design }), labels))!
    const ids = [...d.diagram.nodes, ...d.diagram.edges].map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
