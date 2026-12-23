import './util/sandbox'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as oneshot from '../../src/core/oneshot'
import type { Job } from '../../src/core/oneshot'

afterEach(() => void vi.useRealTimers())

it('fails at once where no app shows sessions', async () => {
  await expect(oneshot.ask('grok', 'default', 'Say hi', '.')).rejects.toThrow(/^Grok answers only in a Cosmo session/)
})

describe('a job', () => {
  const ask = (prompt: string): { job: Job; answer: Promise<string> } => {
    let job: Job | null = null
    oneshot.serve((asked) => (job = asked))
    const answer = oneshot.ask('grok', 'default', prompt, '/w')
    return { job: job!, answer }
  }

  it('waits for its answer; the first outcome counts', async () => {
    const { job, answer } = ask('Say hi')
    expect([job.kind, job.model, job.prompt, job.cwd, job.open()]).toEqual(['grok', 'default', 'Say hi', '/w', true])
    job.finish('hi')
    job.fail('too late')
    expect(await answer).toBe('hi')
    expect(job.open()).toBe(false)
  })

  it('ends with why there is no answer', async () => {
    const { job, answer } = ask('Again')
    job.fail('The session was stopped')
    await expect(answer).rejects.toThrow('The session was stopped')
  })

  it('is given up after an hour', async () => {
    vi.useFakeTimers()
    const { job, answer } = ask('Never')
    const given = expect(answer).rejects.toThrow('Grok did not answer within an hour')
    vi.advanceTimersByTime(60 * 60_000)
    await given
    expect(job.open()).toBe(false)
  })
})

it('names the answer’s file, and its first message is one line', () => {
  const [request, answer] = ['/w/.cosmo/runs/ask-1.request.md', '/w/.cosmo/runs/ask-1.answer.md']
  const text = oneshot.requestText('List tasks as JSON', answer)
  expect(text).toContain(`\n    ${answer}\n`)
  expect(text.endsWith('List tasks as JSON\n')).toBe(true)
  const first = oneshot.firstMessage(request, answer)
  expect([first.includes(request), first.includes(answer), first.includes('\n')]).toEqual([true, true, false])
})
