import { Terminal } from '@xterm/headless'
import type { Terminal as WindowTerminal } from '@xterm/xterm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../resources/locales/app/en.json'
import tr from '../../resources/locales/app/tr.json'
import type { Pane } from '../../src/core/panes'
import type { ShellChoice } from '../../src/core/term_settings'
import { TAB_COLORS, type TerminalTab } from '../../src/shared/terminals'
import { readPress } from '../../src/renderer/features/terminals/view/keys'
import { backToPlace, keepPlace } from '../../src/renderer/features/terminals/view/places'
import { type Match, search } from '../../src/renderer/features/terminals/view/search'

const leaf = (id: string): Pane => ({ weight: 1, node: { terminal: id } })
/** Tabs by the ids of their panes. */
const tabs = (...all: string[]): TerminalTab[] => all.map((ids) => (ids.length === 1 ? leaf(ids) : { weight: 1, node: { split: { axis: 'row', children: [...ids].map(leaf) } } }))

describe('what is looked at among the tabs', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  const { activeOf, afterClose, byUse, lastIn, stepTab, tabOf } = await import('../../src/renderer/features/terminals/place')
  const four = tabs('a', 'bc', 'd', 'e')

  it('is the pane used last that is still there', () => {
    expect(activeOf(four, ['x', 'c', 'a'])).toBe('c')
    expect(activeOf(four, [])).toBe('a')
    expect(activeOf([], ['a'])).toBe(null)
    expect(lastIn(four[1]!, ['d', 'c', 'b'])).toBe('c')
  })
  it('goes on beside what was closed: in its split, else in the tab that has its place', () => {
    expect(afterClose(four, tabs('a', 'b', 'd', 'e'), 'c', ['c', 'a', 'b'])).toBe('b')
    expect(afterClose(four, tabs('a', 'bc', 'e'), 'd', ['d', 'a'])).toBe('e')
    expect(afterClose(four, tabs('a', 'bc', 'd'), 'e', ['e', 'a'])).toBe('d')
    expect(afterClose(tabs('a'), [], 'a', ['a'])).toBe(null)
  })
  it('steps round at the ends, by kind when asked, and by last use', () => {
    expect(stepTab(four, 'e', 1)).toBe(four[0])
    expect(stepTab(four, 'a', -1)).toBe(four[3])
    expect(stepTab(four, 'a', 1, (tab) => tab !== four[1])).toBe(four[2])
    expect(stepTab(tabs('a'), 'a', 1)).toBe(null)
    expect(byUse(four, ['d', 'c', 'b', 'a'])).toEqual([four[2], four[1], four[0], four[3]])
    expect(tabOf(four, 'c')).toBe(four[1])
  })
})

/** A terminal that shows `text`, as the window's do. */
async function showing(text: string, cols = 20, rows = 5): Promise<WindowTerminal> {
  const terminal = new Terminal({ cols, rows, scrollback: 200_000, allowProposedApi: true })
  await new Promise<void>((done) => terminal.write(text.replaceAll('\n', '\r\n'), done))
  return terminal as unknown as WindowTerminal
}
async function find(terminal: WindowTerminal, words: string): Promise<{ matches: readonly Match[]; calls: number }> {
  let [matches, calls]: [readonly Match[], number] = [[], 0]
  await search({ buffer: terminal.buffer.active, cols: terminal.cols }, words, new AbortController().signal, (now) => {
    matches = now
    calls++
  })
  return { matches, calls }
}

describe('finding text in a terminal', () => {
  it('has the newest first, over the edge of a row, and minds capitals only when there are some', async () => {
    const terminal = await showing('Error one\nan error that is longer than a row\nno\nERROR error')
    const { matches } = await find(terminal, 'error')
    expect(matches.map(({ from }) => from)).toEqual([[6, 4], [0, 4], [3, 1], [0, 0]])
    expect((await find(terminal, 'Error')).matches.map(({ from }) => from)).toEqual([[0, 0]])
    // "that is longer than" goes on in the next row.
    expect((await find(terminal, 'longer than')).matches).toEqual([{ from: [17, 1], to: [7, 2] }])
    expect((await find(terminal, 'nothing')).matches).toEqual([])
  })
  it('counts cells, not letters', async () => {
    const { matches } = await find(await showing('日本 go İx go'), 'go')
    expect(matches).toEqual([{ from: [11, 0], to: [12, 0] }, { from: [5, 0], to: [6, 0] }].map((match) => ({ from: [...match.from], to: [...match.to] })))
  })
  it('lets the window draw while it reads a hundred thousand lines', async () => {
    const terminal = await showing(Array.from({ length: 100_000 }, (_, i) => `line ${i}`).join('\n'))
    // Its own time on the processor: by the clock it would also wait for whatever else this computer does.
    const spent = (): number => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000 }
    let longest = 0
    let last = spent()
    const timer = setInterval(() => {
      longest = Math.max(longest, spent() - last)
      last = spent()
    })
    const { matches, calls } = await find(terminal, 'line 9999')
    clearInterval(timer)
    expect(matches).toHaveLength(11)
    expect(calls).toBeGreaterThan(1)
    expect(longest).toBeLessThan(60)
  })
})

it('comes back to the lines it was scrolled to, also when older ones are gone', async () => {
  const lines = (from: number, to: number): string => Array.from({ length: to - from }, (_, i) => `row ${from + i}`).join('\n')
  const terminal = await showing(lines(0, 100))
  terminal.scrollToLine(40)
  keepPlace('one', terminal)
  const later = await showing(lines(10, 160))
  backToPlace('one', later)
  await vi.waitFor(() => expect(later.buffer.active.viewportY).toBe(30))
  // At the end there is nothing to come back to.
  terminal.scrollToBottom()
  keepPlace('one', terminal)
  const again = await showing(lines(0, 200))
  backToPlace('one', again)
  expect(again.buffer.active.viewportY).toBe(again.buffer.active.baseY)
})

describe('reading a key press', () => {
  const press = (event: Partial<KeyboardEvent> & { altGraph?: boolean }) => readPress({
    keyCode: 0, code: '', key: '', isComposing: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, getModifierState: () => event.altGraph ?? false, ...event
  } as KeyboardEvent, false, false)
  let mac: typeof press
  beforeAll(() => {
    mac = (event) => readPress({ keyCode: 0, code: '', key: '', isComposing: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, getModifierState: () => false, ...event } as KeyboardEvent, true, true)
  })

  it('knows named keys, AltGr, and Latin letters on another keyboard', () => {
    expect(press({ key: 'Tab', code: 'Tab', shiftKey: true })).toMatchObject({ key: 'tab', text: null, mods: { shift: true } })
    expect(press({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, altGraph: true })).toMatchObject({ key: '@', text: '@', mods: { ctrl: false, alt: false } })
    expect(press({ key: 'с', code: 'KeyC', ctrlKey: true })).toMatchObject({ key: 'c', text: null, mods: { ctrl: true } })
    expect(press({ key: 'ş', code: 'Semicolon' })).toMatchObject({ key: 'ş', text: 'ş' })
  })
  it('leaves dead keys, composing and lone modifiers to the browser', () => {
    expect(press({ key: 'Dead', code: 'BracketLeft' })).toBe(null)
    expect(press({ key: 'a', code: 'KeyA', isComposing: true })).toBe(null)
    expect(press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })).toBe(null)
  })
  it('takes Option as Alt on macOS when the user wants that (T12)', () => {
    expect(mac({ key: 'ƒ', code: 'KeyF', altKey: true })).toMatchObject({ key: 'f', text: null, mods: { alt: true } })
  })
})

it('has a name for every shell and every colour, in both languages', () => {
  const shells: Record<ShellChoice, true> = { system: true, power_shell: true, cmd: true, wsl: true, custom: true }
  const keys = [...Object.keys(shells).map((shell) => `term.shell_${shell}`), ...['none', ...TAB_COLORS].map((color) => `term.color_${color}`)]
  for (const texts of [en, tr]) expect(keys.filter((key) => !(key in texts))).toEqual([])
})
