import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from './util/session'
import { now } from '../../src/core/model'
import { setLocale } from '../../src/core/i18n'
import type { Json } from '../../src/core/session/json'
import { claudeLimit, claudeLimitLine, errorLimit } from '../../src/core/session/limit_text'
import { clock, collect as limits, RateLimits } from '../../src/core/session/limits'
import { claudePriceKey, codexPriceKey, estimateCost } from '../../src/core/session/prices'
import type { Roots } from '../../src/core/session/session_files'
import { collect as stats, Stats } from '../../src/core/session/stats'
import { rateWindows } from '../../src/core/session/usage_ledger'

const json = (line: string): Json => JSON.parse(line) as Json
const iso = (secs = now()): string => new Date(secs * 1000).toISOString()
const rootsIn = (base: string): Roots => ({ claude_projects: path.join(base, 'claude'), codex_sessions: path.join(base, 'codex') })
const HOUR = 3600
const DAY = 86_400

describe('limit texts', () => {
  const at = 1_000_000

  it('reported as errors are read', () => {
    const resets = (message: string): number | null | undefined => errorLimit(message, at)?.resets_at
    expect(resets("You've hit your usage limit. Upgrade to Pro or try again in 2 hours 5 minutes.")).toBe(at + 2 * HOUR + 300)
    expect(resets('RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Your quota will reset after 2h5m3s.')).toBe(at + 2 * HOUR + 303)
    // agy 1.5.30's own words, as it printed them.
    expect(resets('Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 8m45s.')).toBe(at + 525)
    expect(errorLimit("You've hit your weekly usage limit, try again in 3 days", at)).toEqual({ window: 'weekly', resets_at: at + 3 * DAY })
    expect(resets('Quota exceeded for this project')).toBeNull()
    expect(errorLimit('context window exceeded', at)).toBeNull()
    expect(errorLimit('stream disconnected before completion', at)).toBeNull()
    const clockTime = resets("You've hit your usage limit. Try again at 3:05 PM.")!
    expect(clockTime).toBeGreaterThan(at)
    expect(clockTime).toBeLessThanOrEqual(at + DAY)
  })

  it('of Claude are read, prose about limits is not', () => {
    const seen = 1_765_000_000
    expect(claudeLimitLine('Claude AI usage limit reached|1765003600', seen)).toEqual({ window: null, resets_at: 1_765_003_600 })
    const hit = claudeLimitLine("You've hit your session limit · resets 3pm (UTC)", seen)!
    expect(hit.window).toBe('session')
    expect(hit.resets_at! % DAY).toBe(15 * HOUR)
    expect(hit.resets_at! - seen).toBeGreaterThan(0)
    expect(hit.resets_at! - seen).toBeLessThanOrEqual(DAY)
    expect(claudeLimitLine('You\u2019ve hit your weekly limit · resets Dec 12, 9:30am (UTC)', seen)).toEqual({ window: 'weekly', resets_at: Date.parse('2025-12-12T09:30:00Z') / 1000 })
    expect(claudeLimitLine('We should add a rate limit to the API.', seen)).toBeNull()
    const record = json('{"type":"assistant","isApiErrorMessage":true,"message":{"content":[{"type":"text","text":"Claude AI usage limit reached|1765003600"}]}}')
    expect(claudeLimit(record, seen)?.limit.resets_at).toBe(1_765_003_600)
  })

  it('count from when they were written, in the zone they name, over New Year too', () => {
    const resets = (line: string, written: string): string => iso(claudeLimitLine(line, Date.parse(written) / 1000)!.resets_at!)
    expect(resets("You've hit your weekly limit · resets Jan 2, 3pm (UTC)", '2026-12-30T10:00:00Z')).toBe('2027-01-02T15:00:00.000Z')
    expect(resets("You've hit your session limit · resets 3pm (America/New_York)", '2026-07-01T10:00:00Z')).toBe('2026-07-01T19:00:00.000Z')
    expect(resets("You've hit your session limit · resets 1:30am (Europe/Istanbul)", '2026-07-01T23:00:00Z')).toBe('2026-07-02T22:30:00.000Z')
    // The night the clocks change.
    expect(resets("You've hit your session limit · resets 9am (America/New_York)", '2026-03-08T04:00:00Z')).toBe('2026-03-08T13:00:00.000Z')
  })
})

describe('limits', () => {
  const windows = (at: string, limits: object): string => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } })
  const hit = (at: string, text: string): string => JSON.stringify({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text }] } })

  it('read the windows of a token count', () => {
    const record = json(
      '{"timestamp":"2025-12-06T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":42.0,"window_minutes":300,"resets_in_seconds":600},"secondary":{"used_percent":81.5,"window_minutes":10080,"resets_at":1765500000}}}}'
    )
    const found = rateWindows(record.payload?.rate_limits, 1000)
    expect(found).toEqual([{ label: '5h', used_percent: 42, resets_at: 1600 }, { label: 'weekly', used_percent: 81.5, resets_at: 1_765_500_000 }])
    expect(RateLimits.maxUsed({ provider: 'codex', windows: found, seen_at: 1000, limit: null })).toBe(81.5)
    expect(RateLimits.maxUsed({ provider: 'claude', windows: [], seen_at: 0, limit: null })).toBe(0)
  })

  it('take the newest record of all rollouts, and a window that has reset is empty', async () => {
    const base = folder('usage')
    const seen = now() - 100
    const one = (used: number, left: number): object => ({ primary: { used_percent: used, window_minutes: 300, resets_in_seconds: left } })
    write(path.join(base, 'codex/2025/12/06/rollout-a.jsonl'), [windows(iso(seen - 100), one(10, 6000)), windows(iso(seen), one(12, 6000))])
    // Written later, but its last count is older.
    write(path.join(base, 'codex/2025/12/07/rollout-b.jsonl'), [windows(iso(now() - 900), one(99, 6000)), '{"type":"event_msg","payload":{"type":"task_complete"}}'])
    expect(await limits(rootsIn(base))).toMatchObject([{ provider: 'codex', seen_at: seen, windows: [{ used_percent: 12 }] }])
    const reset = folder('usage')
    write(path.join(reset, 'codex/2025/12/06/rollout-a.jsonl'), [windows(iso(now() - 2000), one(97, 600))])
    expect(await limits(rootsIn(reset))).toMatchObject([{ windows: [{ used_percent: 0, resets_at: null }] }])
  })

  it.skipIf(process.getuid?.() === 0)('are not hidden by a file that cannot be read or has broken text in it', async () => {
    const base = folder('usage')
    const locked = write(path.join(base, 'claude/p/locked.jsonl'), [hit(iso(), 'x')])
    fs.chmodSync(locked, 0)
    const broken = path.join(base, 'claude/p/broken.jsonl')
    const resets = now() + HOUR
    fs.writeFileSync(broken, Buffer.concat([Buffer.from([0x7b, 0xc3, 0x28, 0xff, 0x0a]), Buffer.from(`${hit(iso(), `Claude AI usage limit reached|${resets}`)}\n`), Buffer.from([0xe2, 0x82])]))
    write(path.join(base, 'codex/2025/12/06/rollout-a.jsonl'), [windows(iso(), { primary: { used_percent: 5 } })])
    expect(await limits(rootsIn(base))).toMatchObject([{ provider: 'codex' }, { provider: 'claude', limit: { resets_at: resets } }])
  })

  it('of Claude hold until they reset; one that names no time only for its window', async () => {
    const found = async (...lines: string[]): Promise<unknown> => {
      const base = folder('usage')
      write(path.join(base, 'claude/p/a.jsonl'), lines)
      return (await limits(rootsIn(base)))[0]?.limit ?? null
    }
    expect(await found(hit(iso(now() - DAY), `Claude AI usage limit reached|${now() - 60}`))).toBeNull()
    expect(await found(hit(iso(now() - HOUR), "You've hit your session limit"))).toEqual({ window: 'session', resets_at: null })
    expect(await found(hit(iso(now() - 6 * HOUR), "You've hit your session limit"))).toBeNull()
    expect(await found(hit(iso(now() - 3 * DAY), "You've hit your weekly limit"))).toEqual({ window: 'weekly', resets_at: null })
  })

  it('show their time in the user\'s words', () => {
    setLocale('en')
    const today = new Date().setHours(15, 30, 0, 0) / 1000
    expect(clock(today)).toBe('15:30')
    expect(clock(new Date(2031, 11, 12, 9, 5).getTime() / 1000)).toBe('Dec 12 09:05')
    setLocale('tr')
    expect(clock(new Date(2031, 11, 12, 9, 5).getTime() / 1000)).toBe('12 Ara 09:05')
    setLocale('en')
  })
})

describe('stats', () => {
  const request = (id: string, output: number, at = iso()): string =>
    JSON.stringify({ type: 'assistant', timestamp: at, requestId: `r-${id}`, message: { id: `m-${id}`, model: 'claude-opus-4-5', usage: { input_tokens: 1000, output_tokens: output }, content: [] } })
  const count = (total: number | null, last: object, at = iso()): string =>
    JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: last, ...(total !== null && { total_token_usage: { total_tokens: total } }) } } })

  it('find the price of a model by its id', () => {
    expect(
      ['claude-opus-4-5-20251101', 'claude-sonnet-4-20250514', 'claude-opus-4.0', 'claude-3-5-sonnet-20241022', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-unknown-9'].map(claudePriceKey)
    ).toEqual(['claude-opus-4-5', 'claude-sonnet-4', 'claude-opus-4', 'claude-sonnet-3-5', 'claude-opus-5-5', 'claude-opus-5-6', null])
    expect(['gpt-5.1-codex-max-high', 'gpt-5.5 (medium)', 'gpt-5-codex', 'gpt-6.2-sol-xhigh', 'o3'].map(codexPriceKey)).toEqual(['gpt-5.1-codex-max', 'gpt-5.5', 'gpt-5', 'gpt-6.2-sol', null])
    const million = { input: 1_000_000, output: 1_000_000, cache_read: 0, cache_write: 0 }
    expect(estimateCost('claude', 'claude-opus-4-5', million)).toBe(30)
    expect(estimateCost('claude', 'mystery', million)).toBeNull()
  })

  it('cost more when they are kept in the cache for an hour, or are long for a model that charges for it', async () => {
    const written = { input: 0, output: 0, cache_read: 0, cache_write: 1_000_000 }
    expect([0, 500_000, 1_000_000].map((hour) => estimateCost('claude', 'claude-opus-5-6', written, hour))).toEqual([5, 6.5, 8])
    // OpenAI's cost twice as much from 272,000 tokens on, and their answers half as much again.
    const astra = (input: number): number => estimateCost('codex', 'gpt-6.3-astra', { input, output: 100_000, cache_read: 0, cache_write: 0 })!
    expect([200_000, 300_000].map(astra)).toEqual([expect.closeTo(5.6), expect.closeTo(10.8)])
    const haiku = (cache_read: number): number => estimateCost('claude', 'claude-haiku-5-5', { input: 0, output: 10_000, cache_read, cache_write: 0 })!
    expect(haiku(100_000)).toBeCloseTo(0.006, 6)
    expect(haiku(200_000)).toBeCloseTo(0.035, 6)
    const usage = { input_tokens: 0, output_tokens: 1, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 } }
    const base = folder('hour')
    write(path.join(base, 'claude/p/s.jsonl'), [JSON.stringify({ type: 'assistant', timestamp: iso(), requestId: 'r', message: { id: 'm', model: 'claude-opus-5-6', usage, content: [] } })])
    expect((await stats(rootsIn(base), 2)).models[0]!.cost).toBeCloseTo(8.00002, 6)
  })

  it('count each request once, with its last numbers', async () => {
    const base = folder('usage')
    // One reply in two records, the first with half of its count, and a second reply.
    write(path.join(base, 'claude/p/s.jsonl'), [request('a', 5), request('a', 10), request('b', 20)])
    // A resumed session repeats the old one; a subagent's requests are billed too.
    write(path.join(base, 'claude/p/s2.jsonl'), [request('a', 10), request('b', 20)])
    write(path.join(base, 'claude/p/s/subagents/agent-x.jsonl'), [request('c', 7)])
    const last = { input_tokens: 500, cached_input_tokens: 200, output_tokens: 50 }
    write(path.join(base, 'codex/2026/12/09/rollout-x.jsonl'), ['{"type":"turn_context","payload":{"model":"gpt-5.5"}}', count(550, last), count(550, last), count(1100, last)])
    const found = await stats(rootsIn(base), 2)
    expect(found.models).toEqual([
      { agent: 'claude', model: 'claude-opus-4-5', tokens: { input: 3000, output: 37, cache_read: 0, cache_write: 0 }, cost: expect.closeTo(0.015925) },
      { agent: 'codex', model: 'gpt-5.5', tokens: { input: 600, output: 100, cache_read: 400, cache_write: 0 }, cost: expect.closeTo(0.0062) }
    ])
    expect(Stats.totalTokens(found)).toBe(3037 + 1100)
    expect(Stats.totalCost(found)).toEqual([expect.closeTo(0.022125), false])
    expect(found.days.map((d) => d.agent)).toEqual(['claude', 'codex'])
    expect(found.days[0]!.day).toMatch(/^\d{4}-\d\d-\d\d$/)
  })

  it('read on where a transcript was read to, and anew when it was replaced', async () => {
    const base = folder('usage')
    const file = write(path.join(base, 'claude/p/s.jsonl'), [request('a', 1)])
    const output = async (): Promise<number> => (await stats(rootsIn(base), 2)).models[0]!.tokens.output
    expect(await output()).toBe(1)
    fs.appendFileSync(file, `${request('b', 2)}\n${request('c', 4)}`)
    // The last line is still being written.
    expect(await output()).toBe(3)
    fs.appendFileSync(file, '\n')
    expect(await output()).toBe(7)
    write(`${file}.new`, [request('d', 100), request('e', 1), request('f', 1), request('g', 1)])
    fs.renameSync(`${file}.new`, file)
    expect(await output()).toBe(103)
  })

  it('leave out what is older than asked, day by day', async () => {
    const base = folder('usage')
    write(path.join(base, 'claude/p/s.jsonl'), [request('a', 1, iso(now() - 10 * DAY)), request('b', 2, iso(now() - 3 * DAY)), request('c', 4)])
    const found = await stats(rootsIn(base), 7)
    expect(found.days.map((d) => d.tokens.output)).toEqual([2, 4])
    expect(found.days[0]!.day < found.days[1]!.day).toBe(true)
    expect((await stats(rootsIn(base), 30)).days).toHaveLength(3)
  })
})
