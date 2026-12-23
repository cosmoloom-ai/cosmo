import './util/sandbox'
import { Fed, settled, Window } from './util/fed'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.useRealTimers())

describe('those a terminal is shown to', () => {
  it('get the screen first and then what follows, sizes and the end in their place', async () => {
    const terminal = new Fed()
    terminal.print('before\r\n')
    await settled()
    const window = new Window(terminal)
    await settled()
    terminal.print('x'.repeat(50))
    terminal.resize(60, 6)
    terminal.print('y'.repeat(55))
    terminal.end()
    await settled()
    expect(window.kinds).toEqual(['screen', 'output', 'size', 'output', 'exit'])
    expect(window.vt.historyText()).toBe(terminal.vt.historyText())
    expect(window.vt.activeLines()).toEqual(terminal.lines())
    expect(window.got.findLast((message) => message.kind === 'output')!.seq).toBe(8 + 50 + 55)
    // Who comes after the end hears of it too.
    const late = new Window(terminal)
    await settled()
    expect(late.kinds).toEqual(['screen', 'exit'])
  })

  it('get one batch at a time, larger ones when they are slow', async () => {
    const terminal = new Fed()
    const window = new Window(terminal, false)
    await settled()
    for (let i = 0; i < 50; i++) {
      terminal.print(`line ${i}\r\n`)
      await settled()
    }
    expect(window.kinds).toEqual(['screen'])
    window.readAll()
    expect(window.kinds).toEqual(['screen', 'output'])
    window.readAll()
    expect(window.vt.historyText()).toBe(terminal.vt.historyText())
  })

  it('that fell far behind get the screen as it is, not everything they missed', async () => {
    const terminal = new Fed()
    const window = new Window(terminal, false)
    await settled()
    const lines = Array.from({ length: 500_000 }, (_, i) => `line ${i}\r\n`).join('')
    terminal.print(lines)
    await vi.waitUntil(() => terminal.lines().includes('line 499999'), 10_000)
    window.readAll()
    await settled()
    window.readAll()
    await vi.waitUntil(() => window.kinds.length > 1, 10_000)
    window.readAll()
    expect(window.kinds).toEqual(['screen', 'screen'])
    expect((window.got[1] as { data: Uint8Array }).data.length).toBeLessThan(400_000)
    terminal.print('and on\r\n')
    await settled()
    window.readAll()
    expect(window.kinds.at(-1)).toBe('output')
    expect(window.vt.activeLines()).toEqual(terminal.lines())
  })

  it('do not disturb each other', async () => {
    const terminal = new Fed()
    const [slow, fast] = [new Window(terminal, false), new Window(terminal)]
    await settled()
    terminal.print('one\r\n')
    await settled()
    slow.viewer.detach()
    terminal.print('two\r\n')
    await settled()
    expect(slow.kinds).toEqual(['screen'])
    expect(fast.vt.activeLines()).toEqual(['one', 'two'])
    expect(terminal.viewed).toBe(1)
  })
})

describe('whoever listens', () => {
  it('may be gone, or ask for a new size in the middle of the output', async () => {
    const terminal = new Fed()
    const broken = terminal.attach(() => {
      throw new Error('Object has been destroyed')
    })
    const window = new Window(terminal)
    await settled()
    expect(terminal.viewed).toBe(1)
    broken.ack(0)
    terminal.on('title', () => terminal.resize(30, 4))
    terminal.print(`\x1b]2;narrow\x07${'z'.repeat(35)}\r\n`)
    await settled()
    expect([terminal.lines(), window.kinds.slice(1)]).toEqual([['z'.repeat(30), 'z'.repeat(5)], ['output', 'size']])
    expect(window.vt.activeLines()).toEqual(terminal.lines())
  })
})

describe('output', () => {
  it('is held back when it comes faster than it can be read', async () => {
    const terminal = new Fed()
    for (let i = 0; i < 40; i++) terminal.print('some output\r\n'.repeat(1000))
    expect(terminal.held).toEqual([true])
    await vi.waitUntil(() => terminal.held.length === 2)
    expect(terminal.held).toEqual([true, false])
  })

  it('of one terminal does not keep the others or the app waiting', async () => {
    const [busy, quiet] = [new Fed(), new Fed()]
    busy.print('\x1b[31mred\x1b[0m and more of it\r\n'.repeat(400_000))
    let longest = 0
    let last = performance.now()
    const watch = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 1)
    quiet.print('here')
    await vi.waitUntil(() => quiet.lines().includes('here'), { interval: 1 })
    expect(busy.lines().length, 'still reading').toBeGreaterThan(0)
    expect(busy.held.at(-1)).toBe(true)
    await vi.waitUntil(() => busy.held.at(-1) === false, 20_000)
    clearInterval(watch)
    expect(longest).toBeLessThan(60)
  })

  it('that a program is in the middle of drawing is not shown as the screen', async () => {
    const terminal = new Fed()
    terminal.print('\x1b[?2026h\x1b[Hold screen\x1b[?2026l')
    await settled()
    const { revision } = terminal
    terminal.print('\x1b[?2026h\x1b[H\x1b[2Khalf')
    await settled()
    expect([terminal.lines(), terminal.revision]).toEqual([['old screen'], revision])
    terminal.print(' and whole\x1b[?2026l\x1b[?2026h\x1b[Hnext')
    await settled()
    expect([terminal.lines(), terminal.revision > revision]).toEqual([['half and whole'], true])
  })

  it('that never ends drawing is shown after a second', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const terminal = new Fed()
    terminal.print('old')
    await settled()
    terminal.lines()
    terminal.print('\x1b[?2026h new')
    await settled()
    expect(terminal.lines()).toEqual(['old'])
    vi.advanceTimersByTime(1100)
    expect(terminal.lines()).toEqual(['old new'])
  })
})
