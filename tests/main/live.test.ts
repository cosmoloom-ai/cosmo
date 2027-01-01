import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { snapshot } from '../../src/main/ipc/live'

/** A value that is read slowly, with what was sent. */
function setup(readMs = 0) {
  const state = { value: 0, reads: 0, watching: 0 }
  let changed = (): void => {}
  const sent: unknown[] = []
  const live = snapshot<string, number>(
    async (key) => {
      state.reads++
      const { value } = state
      if (readMs) await sleep(readMs)
      if (value < 0) throw Object.assign(new Error(`bad ${key}`), { kind: 'bad' })
      return value
    },
    (_key, tell) => {
      state.watching++
      changed = tell
      return () => void state.watching--
    }
  )
  return { state, sent, open: () => live.open('k', (update) => sent.push(update)), set: (value: number) => { state.value = value; changed() } }
}

describe('live values', () => {
  it('reads once for changes that come together', async () => {
    const { state, sent, open, set } = setup()
    const close = open()
    await vi.waitFor(() => expect(sent).toEqual([{ set: 0 }]))
    for (let n = 1; n <= 50; n++) set(n)
    await vi.waitFor(() => expect(sent).toEqual([{ set: 0 }, { set: 50 }]))
    expect(state.reads).toBe(2)
    close()
    expect(state.watching).toBe(0)
  })
  it('never sends an old value after a change during the read', async () => {
    const { state, sent, open, set } = setup(40)
    const close = open()
    await vi.waitFor(() => expect(state.reads).toBe(1))
    set(7)
    await vi.waitFor(() => expect(sent).toEqual([{ set: 7 }]))
    close()
  })
  it('sends the error with its kind, and recovers', async () => {
    const { sent, open, set } = setup()
    const close = open()
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    set(-1)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    set(3)
    await vi.waitFor(() => expect(sent).toEqual([{ set: 0 }, { error: { message: 'bad k', kind: 'bad', data: null } }, { set: 3 }]))
    close()
  })
  it('sends nothing once closed', async () => {
    const { sent, open, set } = setup(20)
    const close = open()
    set(1)
    close()
    await sleep(60)
    expect(sent).toEqual([])
  })
})
