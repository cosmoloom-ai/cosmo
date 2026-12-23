import { createRequire } from 'node:module'
import './util/sandbox'
import { expect, it } from 'vitest'
import { Vt } from '../../src/core/vt'
import { TerminalView, type ViewMessage, type ViewTerminal } from '../../src/core/vt/view'

const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless')

function view(images = true): { terminal: InstanceType<typeof Terminal>; input: string[]; shown: TerminalView; show(...messages: ViewMessage[]): Promise<void> } {
  const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true, logLevel: 'off' })
  const input: string[] = []
  const shown = new TerminalView(terminal as ViewTerminal, { images, cellSize: () => [10, 20], input: (data) => input.push(data), imagesChanged: () => {} })
  return { terminal, input, shown, show: async (...messages) => void (await Promise.all(messages.map((m) => new Promise<void>((done) => shown.show(m, done))))) }
}

const output = (text: string): ViewMessage => ({ kind: 'output', seq: 0, data: Buffer.from(text) })
const rows = (terminal: InstanceType<typeof Terminal>): string[] =>
  Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(terminal.buffer.active.baseY + y)?.translateToString(true) ?? '')

it('answers no question of a program: the core did', async () => {
  const { terminal, input, show } = view()
  await show(output('\x1b[c\x1b[>c\x1b[6n\x1b[5n\x1b]10;?\x07\x1b]4;1;?\x07\x1b[?2026$p\x1bP$qm\x1b\\\x1b[>q\x1b[?u\x1b[18t'))
  expect(input).toEqual([])
  terminal.input('typed')
  terminal.input('answer', false)
  terminal.input('\x1b[I', false)
  expect(input).toEqual(['typed', '\x1b[I'])
})

it('takes a new size where it came in the output', async () => {
  const { terminal, show } = view()
  const [wide, narrow] = ['x'.repeat(20), 'y'.repeat(12)]
  await show(output(`${wide}\r\n`), { kind: 'size', cols: 10, rows: 4 }, output(narrow))
  expect([terminal.cols, terminal.rows, rows(terminal)]).toEqual([10, 4, [wide.slice(0, 10), wide.slice(10), narrow.slice(0, 10), narrow.slice(10)]])
})

it('a screen replaces what was shown', async () => {
  for (const images of [true, false]) {
    const { terminal, show } = view(images)
    await show(output('old\x1b[?1049h\x1b[31mold too\x1b[?1h'), { kind: 'screen', seq: 9, cols: 30, rows: 6, data: Buffer.from('new') }, output('er'))
    expect([terminal.cols, terminal.rows, rows(terminal)[0], terminal.buffer.active.type, terminal.modes.applicationCursorKeysMode]).toEqual([30, 6, 'newer', 'normal', false])
  }
})

it('keys follow the program', async () => {
  const { shown, show } = view()
  await show(output('\x1b[>1u'))
  expect(shown.keyboard.encode('enter', null, { shift: true, ctrl: false, alt: false, super_key: false }, false)).toBe('\x1b[13;2u')
})

it('a screen is not seen half built, unless its program was drawing', async () => {
  for (const drawing of [false, true]) {
    const vt = new Vt(20, 5, { images: false, scrollback: 100 })
    vt.write(`\x1b[31mline\x1b[m\r\n${drawing ? '\x1b[?2026h' : ''}half`)
    const { terminal, show } = view(false)
    const holds: boolean[] = []
    // The screen's text comes: is drawing held back?
    terminal.parser.registerCsiHandler({ final: 'm' }, () => (holds.push(terminal.modes.synchronizedOutputMode), false))
    await show({ kind: 'screen', seq: 0, cols: 20, rows: 5, data: vt.snapshot() })
    expect([holds.length > 0, holds.every(Boolean), terminal.modes.synchronizedOutputMode]).toEqual([true, true, drawing])
  }
})
