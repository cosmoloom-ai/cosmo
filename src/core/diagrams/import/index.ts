/** One box for every source the editor draws from: the format is recognised from the text (or chosen) and its parser runs. */

import type { Draft, Labels, Warning } from './types'

export type { Labels, Warning }

/** Most characters a pasted source may have. */
export const MAX_IMPORT_CHARS = 8_000_000

type Parser = (text: string, labels: Labels) => Promise<Draft | null>

/** Product and file names are the same in every language. */
const FORMATS = {
  kicad_net: { name: 'KiCad .net', kind: 'hw-schematic', parse: async (text) => (await import('./kicad_netlist')).parseNetlist(text) },
  kicad_sch: { name: 'KiCad .kicad_sch', kind: 'hw-schematic', parse: async (text) => (await import('./kicad_schematic')).parseSchematic(text) },
  cube_mx: { name: 'STM32CubeMX .ioc', kind: 'hw-schematic', parse: async (text, labels) => (await import('./cubemx')).parseIoc(text, labels) },
  devicetree: { name: 'Devicetree .dts / .overlay', kind: 'hw-schematic', parse: async (text) => (await import('./devicetree')).parseDevicetree(text) },
  verilog: { name: 'Verilog / SystemVerilog', kind: 'fpga-block', parse: async (text, labels) => (await import('./verilog')).parseVerilog(text, labels) },
  vhdl: { name: 'VHDL', kind: 'fpga-block', parse: async (text, labels) => (await import('./vhdl')).parseVhdl(text, labels) },
  vivado_bd: { name: 'Vivado .bd', kind: 'fpga-block', parse: async (text, labels) => (await import('./vivado')).parseVivado(text, labels) },
  qsys: { name: 'Quartus .qsys', kind: 'fpga-block', parse: async (text, labels) => (await import('./qsys')).parseQsys(text, labels) },
  model_summary: { name: 'torchinfo / Keras summary', kind: 'nn-architecture', parse: async (text) => (await import('./summary')).parseModelSummary(text) },
} satisfies Record<string, { name: string; kind: string; parse: Parser }>

export type Format = keyof typeof FORMATS

export const Format = {
  all: (): Format[] => Object.keys(FORMATS) as Format[],
  name: (format: Format): string => FORMATS[format].name,
  /** The kind of diagram it gives. */
  kind: (format: Format): string => FORMATS[format].kind,
}

/** What the start of a text must have to be of a format; the first that fits counts. */
const SIGNS: readonly (readonly [format: Format, ...signs: RegExp[]])[] = [
  ['kicad_net', /^\(\s*export\b/, /\(\s*(components|nets)\b/],
  ['kicad_sch', /^\(\s*kicad_sch\b/],
  ['cube_mx', /^#MicroXplorer|^Mcu\.(Family|Name|UserName|Pin\d+|IP\d+)[ \t]*=/m],
  ['vivado_bd', /^[{[]/, /"design"\s*:/, /"(components|design_info|interface_nets)"\s*:/],
  ['qsys', /<system\b[^<>]*>/, /<module\b[^<>]*\bkind\s*=/],
  ['model_summary', /Layer \(type/, /Param #|Output Shape/],
  ['vhdl', /\bentity\s+\w+\s+is\b|\barchitecture\s+\w+\s+of\s+\w+\s+is\b/i],
  ['verilog', /\b(module|macromodule)\s+\w+/, /\bendmodule\b/],
  ['devicetree', /\/dts-v1\/\s*;|^[ \t]*(&[A-Za-z_]\w*|\/)\s*\{|\bcompatible\s*=\s*"[^"\n]*"\s*[,;]/m],
]

/** The format of a pasted text, from its first part; null when it is none of them. */
export function detect(text: string): Format | null {
  const start = text.slice(0, 200_000).trimStart()
  return SIGNS.find(([, ...signs]) => signs.every((sign) => sign.test(start)))?.[0] ?? null
}

/** The diagram an import gives, with its counts and what it could not read. */
export interface Imported extends Draft {
  format: Format
}

/** Draws a source; null when it cannot be read as that format. */
export async function import_(text: string, format: Format, labels: Labels): Promise<Imported | null> {
  if (text.length > MAX_IMPORT_CHARS) throw new Error(`the text is longer than ${MAX_IMPORT_CHARS} characters`)
  const draft = await FORMATS[format].parse(text.replace(/^\uFEFF/, ''), labels)
  return draft && { format, ...draft }
}
