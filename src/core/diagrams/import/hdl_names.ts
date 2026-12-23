/** What the names in a hardware description say: clocks and resets, bus interfaces, directions, what a block is. */

export type Dir = 'in' | 'out' | 'inout'

/** Names longer than this are machine made and say nothing; the patterns below would only be slow on them. */
const LONGEST = 200

const CLOCK = /^(?:.*_)?(?:a?clk|clock)(?:_?\d+|_?in\d*|_?out\d*|_[pn])?$/i
const RESET = /^(?:.*_)?(?:a?rst|a?reset)(?:_?n|_ni|_in|_out)?$/i

export const isClock = (name: string): boolean => name.length <= LONGEST && CLOCK.test(name)
export const isReset = (name: string): boolean => name.length <= LONGEST && RESET.test(name)

/** Bus interfaces by the names of their signals; the first group is the name of the interface. */
const INTERFACES: readonly (readonly [iface: string, signal: RegExp])[] = [
  ['AXI4-Stream', /^(.+?)_?(tdata|tvalid|tready|tlast|tkeep|tstrb|tuser|tid|tdest)$/i],
  ['AXI4', /^(.*axi.*?)_?(aw|w|b|ar|r)(addr|prot|valid|ready|data|strb|resp|len|size|burst|lock|cache|qos|id|last|user|region)$/i],
  ['APB', /^(.+?)_?(psel|penable|pwrite|paddr|pwdata|prdata|pready|pslverr|pprot|pstrb)$/i],
  ['Wishbone', /^(.*wb.*?)_?(cyc|stb|ack|we|adr|dat|sel|err|rty|cti|bte)(_[io])?$/i],
  ['Avalon-MM', /^(avs|avm|.*_avs|.*_avm)_?\w*?_(address|read|write|readdata|writedata|waitrequest|byteenable|readdatavalid|burstcount)$/i],
  ['Avalon-ST', /^(asi|aso|.*_asi|.*_aso)_?\w*?_(data|valid|ready|startofpacket|endofpacket|empty|channel|error)$/i],
]

export interface PortGroup {
  /** `clock`, `reset`, a bus, or `native` for a plain signal. */
  iface: string
  /** The interface's name, or the port's own. */
  name: string
}

/** `s_axis_tdata` is part of the AXI4-Stream interface `s_axis`. */
export function portGroup(name: string): PortGroup {
  if (isClock(name)) return { iface: 'clock', name }
  if (isReset(name)) return { iface: 'reset', name }
  if (name.length <= LONGEST) {
    for (const [iface, signal] of INTERFACES) {
      const group = signal.exec(name)?.[1]?.replace(/_+$/, '')
      if (group) return { iface, name: group }
    }
  }
  return { iface: 'native', name }
}

/** Part of a bus, not a signal of its own. */
export const isBus = (iface: string): boolean => iface !== 'native' && iface !== 'clock' && iface !== 'reset'

/** A port's direction from its name, when no definition says it. */
export function guessDir(name: string): Dir | null {
  if (/^(clk_?out\d*|clkout\d*|locked|peripheral_aresetn|interconnect_aresetn|peripheral_reset|\w*_rst_out|\w*reset_out)$/i.test(name)) return 'out'
  if (isClock(name) || isReset(name)) return 'in'
  if (/^(m\d*_|aso_|avm_)|_o$|^o_|_out$/i.test(name)) return 'out'
  if (/^(s\d*_|asi_|avs_)|_i$|^i_|_in$/i.test(name)) return 'in'
  return /_io$|^io_/i.test(name) ? 'inout' : null
}

const BLOCK_KINDS: readonly (readonly [kind: string, name: RegExp])[] = [
  ['clocking', /clk_wiz|pll|mmcm|clock|altpll|iopll/i],
  ['dma', /dma|datamover/i],
  ['interconnect', /interconnect|smartconnect|crossbar|xbar|axi_bus|noc|bridge/i],
  ['processor', /zynq|processing_system|ps7|ps8|microblaze|nios|riscv|rv32|cpu|cortex|neorv|picorv|vexriscv|hps/i],
  ['memory', /bram|ram|rom|fifo|ddr|mig|emif|memory|hbm|blk_mem/i],
  ['io', /gpio|uart|iobuf|ibuf|obuf|ibufds|obufds|selectio|serdes|gt[hxy]|transceiver|_io\b|spi|i2c|ethernet|mac|pio/i],
]

/** What a block is, from the name of its module or IP; null when the name does not say. */
export const blockKind = (type: string): string | null => BLOCK_KINDS.find(([, name]) => name.test(type))?.[0] ?? null

/** `100 MHz`, `32.768 kHz`. */
export function frequencyText(hz: number | null): string | null {
  if (hz === null || !Number.isFinite(hz) || hz <= 0) return null
  const [unit, scale] = hz >= 1e9 ? ['GHz', 1e9] : hz >= 1e6 ? ['MHz', 1e6] : hz >= 1e3 ? ['kHz', 1e3] : ['Hz', 1]
  return `${Math.round((hz / Number(scale)) * 1000) / 1000} ${unit}`
}

/** A parameter's value: whole numbers as numbers, everything else (`0x10`, `007`, more digits than a number holds) as written. */
export const paramValue = (text: string): number | string => (/^-?(0|[1-9]\d{0,14})$/.test(text) ? Number(text) : text)
