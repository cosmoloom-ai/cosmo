import './util/sandbox'
import { Fed, settled, Window } from './util/fed'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { REST_AFTER_MS } from '../../src/core/term/rest'
import { Theme } from '../../src/core/vt'

// For the whole file: all terminals share one timer.
beforeAll(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))

describe('a quiet terminal', () => {
  const HISTORY = Array.from({ length: 4000 }, (_, i) => `kept line ${i} padded with some words to fill the row`).join('\r\n')

  async function resting(): Promise<Fed> {
    const terminal = new Fed(80, 24)
    terminal.print(`\x1b]2;a title\x07${HISTORY}`)
    await settled()
    vi.advanceTimersByTime(REST_AFTER_MS / 2)
    expect(terminal.packed).toBe(false)
    vi.advanceTimersByTime(REST_AFTER_MS)
    await vi.waitUntil(() => terminal.packed)
    return terminal
  }

  it('is put away, and is all there when it is asked for', async () => {
    const terminal = await resting()
    const { revision } = terminal
    expect([terminal.look.title(), terminal.look.size(), terminal.lines().at(-1), terminal.packed]).toEqual([
      'a title',
      [80, 24],
      'kept line 3999 padded with some words to fill the row',
      true
    ])
    expect(terminal.vt.historyText().split('\n')).toEqual(HISTORY.split('\r\n'))
    expect([terminal.packed, terminal.revision]).toEqual([false, revision])
  })

  it('shows itself to a window without waking', async () => {
    const terminal = await resting()
    const window = new Window(terminal)
    await vi.waitUntil(() => window.kinds.length === 1)
    await settled()
    expect(terminal.packed).toBe(true)
    expect(window.vt.historyText().split('\n')).toEqual(HISTORY.split('\r\n'))
  })

  it('goes on where it was when its program does', async () => {
    const terminal = await resting()
    const titles: string[] = []
    terminal.on('title', (title) => titles.push(title))
    terminal.print('\r\nnext\x1b[6n')
    await vi.waitUntil(() => terminal.lines().at(-1) === 'next')
    expect(terminal.vt.historyText().split('\n')).toEqual([...HISTORY.split('\r\n'), 'next'])
    // It says nothing twice, neither to the app nor to its program.
    expect([titles, terminal.got]).toEqual([[], '\x1b[24;5R'])
  })

  it('has one timer with all others, and none once all rest', async () => {
    const terminals = Array.from({ length: 30 }, () => new Fed())
    for (const terminal of terminals) terminal.print('hello')
    await settled()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(2 * REST_AFTER_MS)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('takes no memory for its history', async () => {
    const buffers = (): number => process.memoryUsage().arrayBuffers / (1 << 20)
    const before = buffers()
    const terminals = Array.from({ length: 10 }, () => new Fed(120, 36))
    for (const terminal of terminals) terminal.print(HISTORY)
    await vi.waitUntil(() => terminals.every((terminal) => terminal.vt.screenRows() >= 4000), 10_000)
    const full = buffers() - before
    expect(full).toBeGreaterThan(40)
    vi.advanceTimersByTime(REST_AFTER_MS + 10)
    await vi.waitUntil(() => terminals.every((terminal) => terminal.packed), 10_000)
    vi.advanceTimersByTime(10_000)
    await vi.waitUntil(() => buffers() - before < full / 10, 10_000)
  })

  it('takes a new theme', async () => {
    const terminal = await resting()
    terminal.setTheme(Theme.light())
    await vi.waitUntil(() => !terminal.packed)
    await settled()
    expect(terminal.vt.theme().bg).toBe(Theme.light().bg)
  })
})
