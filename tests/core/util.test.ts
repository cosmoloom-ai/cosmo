import fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { Revisions } from '../../src/core/events'
import { limiter, mapLimit, SharedCalls, sleep } from '../../src/core/util/async'
import { FileCache } from '../../src/core/util/file_cache'
import { LineReader, LONGEST_LINE } from '../../src/core/util/line_reader'
import { ancestors, canonical, comparable, inside, reason } from '../../src/core/util/paths'
import { coalesce } from '../../src/core/util/timing'
import { useTemp } from './util/temp'

const temp = useTemp()

describe('async', () => {
  it('runs so many tasks at once, in the order they came', async () => {
    const [started, now] = [[] as number[], { running: 0, most: 0 }]
    const task = async (n: number): Promise<number> => {
      started.push(n)
      now.most = Math.max(now.most, ++now.running)
      await sleep(1)
      now.running--
      if (n === 1) throw new Error('one fails')
      return n * 2
    }
    const limit = limiter(2)
    const results = await Promise.allSettled([0, 1, 2, 3, 4].map((n) => limit(() => task(n))))
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : 'failed'))).toEqual([0, 'failed', 4, 6, 8])
    expect(started).toEqual([0, 1, 2, 3, 4])
    expect(now.most).toBe(2)
    expect(await mapLimit([5, 4], 1, (n, i) => Promise.resolve(n * 10 + i))).toEqual([50, 41])
  })

  it('shares an answer only with those who asked before it was looked for', async () => {
    const calls = new SharedCalls()
    let truth = 0
    const ask = (): Promise<number> => calls.run('k', async () => (await sleep(1), truth))
    const early = [ask(), ask()]
    await sleep(0)
    truth = 1
    const late = [ask(), ask()]
    expect(await Promise.all(early)).toEqual([1, 1])
    truth = 2
    expect(new Set(await Promise.all(late))).toEqual(new Set([2]))
    await expect(calls.run('k', () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(await ask()).toBe(2)
  })

  it('stops waiting when told to', async () => {
    const stop = new AbortController()
    const waited = sleep(60_000, stop.signal)
    stop.abort()
    await waited
    await sleep(60_000, stop.signal)
  })
})

it('turns many calls into one, but never holds a steady stream back', () => {
  vi.useFakeTimers()
  const run = vi.fn()
  const call = coalesce(run, 100, 400)
  call()
  vi.advanceTimersByTime(60)
  call()
  vi.advanceTimersByTime(99)
  expect(run).not.toHaveBeenCalled()
  vi.advanceTimersByTime(2)
  expect(run).toHaveBeenCalledTimes(1)
  for (let ms = 0; ms < 1000; ms += 50) {
    call()
    vi.advanceTimersByTime(50)
  }
  expect(run).toHaveBeenCalledTimes(3)
  call.flush()
  call.flush()
  expect(run).toHaveBeenCalledTimes(4)
  call()
  call.cancel()
  vi.advanceTimersByTime(1000)
  expect(run).toHaveBeenCalledTimes(4)
  vi.useRealTimers()
})

it('keeps what a file says until its time or size changes', () => {
  const file = temp.write(temp.at('a.txt'), 'one')
  const past = new Date(Date.now() - 5000)
  fs.utimesSync(file, past, past)
  const read = vi.fn((f: string) => fs.readFileSync(f, 'utf8'))
  const cache = new FileCache(read, 'none', 2)
  expect([cache.get(file), cache.get(file)]).toEqual(['one', 'one'])
  expect(read).toHaveBeenCalledTimes(1)
  // Two writes in one step of the clock.
  fs.writeFileSync(file, 'three')
  fs.utimesSync(file, past, past)
  expect(cache.get(file)).toBe('three')
  fs.writeFileSync(file, 'newer')
  expect(cache.get(file)).toBe('newer')
  fs.rmSync(file)
  expect(cache.get(file)).toBe('none')
})

it('keeps no more files in memory than it is told', () => {
  const files = ['a', 'b', 'c'].map((name) => temp.write(temp.at(name), name))
  const past = new Date(Date.now() - 5000)
  for (const file of files) fs.utimesSync(file, past, past)
  const read = vi.fn((f: string) => fs.readFileSync(f, 'utf8'))
  const cache = new FileCache(read, '', 2)
  for (const file of [...files, files[0]!]) cache.get(file)
  expect(read).toHaveBeenCalledTimes(4)
})

describe('a growing file', () => {
  it('is read line by line, each once', async () => {
    const reader = new LineReader(temp.at('log.jsonl'))
    expect((await reader.read()).lines).toEqual([])
    temp.write(reader.file, 'one\r\nzwei ü\n\nhal')
    expect(await reader.read()).toEqual({ lines: ['one', 'zwei ü', ''], starts: [0, 5, 13], restarted: false })
    fs.appendFileSync(reader.file, 'f\nlast\n')
    expect([(await reader.read(1)).lines, (await reader.read()).lines, (await reader.read()).lines]).toEqual([['half'], ['last'], []])
  })

  it('is read again from its start when it was cut short or replaced', async () => {
    const reader = new LineReader(temp.write(temp.at('log.jsonl'), 'one\ntwo\n'))
    await reader.read()
    fs.writeFileSync(reader.file, 'new\n')
    expect(await reader.read()).toMatchObject({ lines: ['new'], restarted: true })
    temp.write(temp.at('other'), 'much longer than before\n')
    fs.renameSync(temp.at('other'), reader.file)
    expect(await reader.read()).toMatchObject({ lines: ['much longer than before'], restarted: true })
  })

  it('goes on after a line that is far too long', async () => {
    const reader = new LineReader(temp.write(temp.at('log.jsonl'), `one\n${'x'.repeat(LONGEST_LINE + (1 << 20))}\ntwo\n`))
    expect((await reader.read()).lines.map((line) => line.slice(0, 9))).toEqual(['one', 'two'])
  })
})

describe('paths', () => {
  it('are compared as the system does', () => {
    expect(comparable('/a/b/')).toBe('/a/b')
    expect(comparable('\\\\?\\C:\\a').toLowerCase()).toBe('c:/a')
    expect([...ancestors(temp.at('a', 'b'))].slice(0, 3)).toEqual([temp.at('a', 'b'), temp.at('a'), temp.dir])
  })

  it.runIf(process.platform !== 'win32')('are the same through a link, as soon as they are there', () => {
    const link = temp.at('link')
    expect(canonical(link)).toBe(link)
    fs.mkdirSync(temp.at('real', 'sub'), { recursive: true })
    fs.symlinkSync(temp.at('real'), link)
    expect(canonical(link)).toBe(temp.at('real'))
    expect([inside(temp.at('link', 'sub'), temp.at('real')), inside(temp.at('real'), temp.at('real')), inside(temp.at('realm'), temp.at('real'))]).toEqual([true, true, false])
  })

  it('and their errors are told in plain words', () => {
    const failure = (run: () => unknown): unknown => {
      try {
        return run()
      } catch (e) {
        return reason(e)
      }
    }
    expect(failure(() => fs.readFileSync(temp.at('none')))).toBe('No such file or directory')
    expect(reason('text')).toBe('text')
  })
})

it('counts and tells what changed in a workspace, and one bad listener stops no other', () => {
  const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  const revisions = new Revisions()
  const seen: unknown[] = []
  revisions.on('change', () => {
    throw new Error('mine')
  })
  const stop = revisions.on('change', (change) => seen.push(change))
  revisions.bump('git', ['src/a.ts'])
  revisions.bump('tasks')
  stop()
  revisions.bump('git')
  expect(seen).toEqual([{ domain: 'git', ids: ['src/a.ts'] }, { domain: 'tasks', ids: [] }])
  expect([revisions.get('git'), revisions.get('tasks'), revisions.get('runs')]).toEqual([2, 1, 0])
  expect(log.mock.calls.map(([line]) => /Error: mine/.test(String(line)))).toEqual([true, true, true])
  log.mockRestore()
})
