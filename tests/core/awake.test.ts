import { expect, it } from 'vitest'
import { Awake } from '../../src/core/awake'

it('holds the computer awake while the setting wants it, once', () => {
  const calls: string[] = []
  let id = 0
  const awake = new Awake({ start: () => (calls.push('start'), id++), stop: (held) => calls.push(`stop ${held}`) })
  awake.update('off', true)
  awake.update('agent', false)
  expect(awake.held).toBe(false)
  awake.update('agent', true)
  awake.update('on', false)
  expect(awake.held).toBe(true)
  awake.update('agent', false)
  awake.update('off', false)
  awake.update('on', false)
  expect(calls).toEqual(['start', 'stop 0', 'start'])
})
