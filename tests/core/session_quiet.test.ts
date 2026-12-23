import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folder, write } from './util/session'
import { context, follow } from './util/session_reader'
import { ProviderSettings } from '../../src/core/config'
import { OpenCodeReader } from '../../src/core/session/opencode'
import { TranscriptReader } from '../../src/core/session/transcript'

const cli = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock('../../src/core/process', async (original) => ({
  ...(await original<object>()),
  run: async (_: string, args: string[]) => {
    cli.calls.push(args.join(' '))
    return args.includes('--version') ? '2.4.0' : args.includes('list') ? '[]' : '{}'
  }
}))

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
afterEach(() => void vi.useRealTimers())

/** Let the clock of a reader run; `each` is called at every look. A reader that is at rest has one timer. */
async function pass(minutes: number, each = (): void => {}): Promise<void> {
  const rest = async (): Promise<void> => {
    while (vi.getTimerCount() === 0) await new Promise((resolve) => setImmediate(resolve))
  }
  await rest()
  for (const end = Date.now() + minutes * 60_000; Date.now() < end; await rest()) {
    each()
    vi.advanceTimersToNextTimer()
  }
}

describe('what does not come is asked for less and less often', () => {
  it.each([[null, 200, 230], ['gone', 20, 45]])('the transcript of session %s', async (session, least, most) => {
    let looks = 0
    const look = <T>(nothing: T) => async (): Promise<T> => {
      looks++
      return nothing
    }
    follow(new TranscriptReader(context(folder(), { session }), { recent: look([]), byId: look(null), about: async () => ({ session: null, folder: null }), record: () => {} }))
    await pass(10)
    expect(looks).toBeGreaterThan(least)
    expect(looks).toBeLessThan(most)
  })

  it('a session of OpenCode', async () => {
    const data = folder('data')
    const settings = { ...ProviderSettings.default('opencode'), env: new Map([['XDG_DATA_HOME', data]]) }
    const asked = async (each?: () => void): Promise<number> => {
      cli.calls.length = 0
      await pass(10, each)
      return cli.calls.filter((call) => call.includes('list')).length
    }
    const database = write(path.join(data, 'opencode/opencode.db'), 'x')
    follow(new OpenCodeReader(settings, context(folder())))
    // Nothing moves: once a minute.
    expect(await asked()).toBeLessThanOrEqual(12)
    // Another conversation goes on all the time: every ten seconds, not at every look.
    let size = 1
    const moving = await asked(() => void write(database, 'x'.repeat(size++)))
    expect(moving).toBeGreaterThan(40)
    expect(moving).toBeLessThan(75)
  })
})
