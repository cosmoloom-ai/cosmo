import { afterEach, expect, it } from 'vitest'
import { PowerShell, quote } from '../../src/core/powershell'

// Answers a request as PowerShell would, for scripts like `say x`, `throw x`, `hang` and `die`.
const FAKE = `
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const id = /cosmo:(\\d+):/.exec(line)[1]
  const script = Buffer.from(/FromBase64String\\('([^']*)'\\)/.exec(line)[1], 'base64').toString()
  const [verb, ...rest] = script.split(' ')
  const answer = (kind, text) => console.log('noise\\ncosmo:' + id + ':' + kind + ':' + Buffer.from(text).toString('base64'))
  if (verb === 'say') answer('ok', rest.join(' '))
  if (verb === 'pid') answer('ok', String(process.pid))
  if (verb === 'throw') answer('err', rest.join(' '))
  if (verb === 'die') process.exit(1)
})`

const fake = new PowerShell(null, process.execPath, ['-e', FAKE])
afterEach(() => fake.stop())

it('answers scripts one after another from one process', async () => {
  const pids = await Promise.all([fake.run('pid', 5_000), fake.run('pid', 5_000)])
  expect(pids[0]).toBe(pids[1])
  expect(await fake.run('say Merhaba dünya\nsatır 2 "\'', 5_000)).toBe('Merhaba dünya\nsatır 2 "\'')
})

it('a script that throws says why, and the next one still runs', async () => {
  await expect(fake.run('throw no such window', 5_000)).rejects.toMatchObject({ kind: 'failed', message: 'no such window' })
  expect(await fake.run('say on', 5_000)).toBe('on')
})

it('one that hangs or ends is replaced by another', async () => {
  const first = await fake.run('pid', 5_000)
  await expect(fake.run('hang', 100)).rejects.toMatchObject({ kind: 'timed_out' })
  const second = await fake.run('pid', 5_000)
  expect(second).not.toBe(first)
  await expect(fake.run('die', 5_000)).rejects.toMatchObject({ kind: 'not_started' })
  expect(await fake.run('say back', 5_000)).toBe('back')
})

it('each new one loads what its scripts need', async () => {
  let loaded = 0
  const own = new PowerShell(() => `say prelude ${++loaded}`, process.execPath, ['-e', FAKE])
  expect([await own.run('say a', 5_000), await own.run('say b', 5_000), loaded]).toEqual(['a', 'b', 1])
  own.stop()
  expect([await own.run('say c', 5_000), loaded]).toEqual(['c', 2])
  own.stop()
})

it('one that could not load them is replaced, not asked without them', async () => {
  let loaded = 0
  const own = new PowerShell(() => (++loaded === 1 ? 'throw no compiler' : 'say prelude'), process.execPath, ['-e', FAKE])
  await expect(own.run('say a', 5_000)).rejects.toMatchObject({ kind: 'failed', message: 'no compiler' })
  expect([await own.run('say b', 5_000), loaded]).toEqual(['b', 2])
  own.stop()
})

it('a program that is not there says so', async () => {
  await expect(new PowerShell(null, '/no/such/powershell').run('say x', 5_000)).rejects.toMatchObject({ kind: 'not_started' })
})

it('text is quoted for a script', () => {
  expect(quote("it's $home ‘x’")).toBe("'it''s $home ‘‘x’’'")
})
