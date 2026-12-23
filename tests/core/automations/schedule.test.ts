import { afterEach, describe, expect, it } from 'vitest'
import '../util/sandbox'
import { buildRrule, checkZone, describe as describeSchedule, labelEn, latestAtOrBefore, localTime, NEVER, nextAfter, parse, parseDay, parseTime, Preset } from '../../../src/core/automations/schedule'
import { Zone } from '../../../src/core/automations/zone'

const at = (iso: string): number => Date.parse(iso) / 1000
const iso = (t: number | null): string | null => (t === null ? null : new Date(t * 1000).toISOString().replace(':00.000Z', 'Z'))
const next = (schedule: string, after: string, zone = 'UTC', from = 0): string | null => iso(nextAfter(parse(schedule), from, at(after), Zone.of(zone)))
const latest = (schedule: string, now: string, zone = 'UTC', from = 0): string | null => iso(latestAtOrBefore(parse(schedule), from, at(now), Zone.of(zone)))

const DAILY = 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'

it('builds the RRULE of each preset', () => {
  expect(buildRrule('hourly', 9, 15, 1)).toBe('FREQ=HOURLY;BYMINUTE=15')
  expect(buildRrule('daily', 8, 30, 1)).toBe('FREQ=DAILY;BYHOUR=8;BYMINUTE=30')
  expect(buildRrule('weekdays', 9, 0, 1)).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0')
  expect(buildRrule('weekly', 14, 0, 4)).toBe('FREQ=WEEKLY;BYDAY=TH;BYHOUR=14;BYMINUTE=0')
  expect(Preset.all().map((p) => describeSchedule(buildRrule(p, 9, 0, 1)).kind)).toEqual(Preset.all())
  expect([Preset.parse(' Daily '), Preset.parse('0 9 * * *')]).toEqual(['daily', null])
})

describe('reading', () => {
  it.each(['FREQ=DAILY;BYHOUR=9;BYMINUTE=0;INTERVAL=1', 'freq=weekly; byday=mo, tu', '*/10 * * * *', '0 9 * * 1-5', '0 9 * JAN-MAR MON,FRI', '0 9 * * 7', '0 9 * * SAT-SUN', '0 0 29 2 *', '5/20 * ? * ?'])(
    'takes %s',
    (text) => void parse(text)
  )

  it.each([
    ['', 'empty'],
    ['x'.repeat(3000), 'too long'],
    ['FREQ=DAILY;INTERVAL=2', 'INTERVAL=2'],
    ['FREQ=DAILY;COUNT=3', 'COUNT=3'],
    ['FREQ=MONTHLY', 'FREQ=MONTHLY'],
    ['BYHOUR=3', 'needs FREQ'],
    ['FREQ=WEEKLY;BYHOUR=9', 'needs BYDAY'],
    ['FREQ=WEEKLY;BYDAY=XX', 'unknown day "XX"'],
    ['FREQ=HOURLY;BYHOUR=9', 'only BYMINUTE'],
    ['FREQ=DAILY;BYDAY=MO', 'takes BYHOUR'],
    ['FREQ=DAILY;BYHOUR=24', 'not an hour 0-23'],
    ['FREQ=DAILY;BYMINUTE=-1', 'not a minute'],
    ['FREQ=DAILY;FREQ=DAILY', 'twice'],
    ['FREQ=DAILY;nonsense', 'KEY=VALUE'],
    ['0 9 * *', 'five fields'],
    ['60 * * * *', 'not from 0 to 59'],
    ['*/0 * * * *', 'step 0'],
    ['*/61 * * * *', 'step 61'],
    ['*/2/3 * * * *', 'not a step'],
    ['5-1 * * * *', 'backwards'],
    ['5- * * * *', 'not a minute'],
    ['1,, * * * *', 'empty term'],
    ['0 9 * * FRI-MON', 'backwards'],
    ['0 0 30 2 *', 'never runs']
  ])('refuses %s', (text, why) => {
    expect(() => parse(text)).toThrow(why)
  })
})

describe('the next and the latest time', () => {
  it.each([
    // 2026-12-09 is a Wednesday.
    [DAILY, '2026-12-09T10:20Z', '2026-12-10T09:00Z'],
    [DAILY, '2026-12-09T09:00Z', '2026-12-10T09:00Z'],
    ['FREQ=HOURLY;BYMINUTE=15', '2026-12-09T10:20Z', '2026-12-09T11:15Z'],
    [buildRrule('weekdays', 9, 0, 1), '2026-12-11T12:00Z', '2026-12-14T09:00Z'],
    [buildRrule('weekly', 14, 0, 4), '2026-12-09T10:20Z', '2026-12-10T14:00Z'],
    ['*/10 * * * *', '2026-12-09T10:23Z', '2026-12-09T10:30Z'],
    ['0 18 * * 1-5', '2026-12-09T10:23Z', '2026-12-09T18:00Z'],
    ['0 9 * * SAT-SUN', '2026-12-12T10:00Z', '2026-12-13T09:00Z'],
    // Both day fields given: either one matches.
    ['0 0 1 * MON', '2026-12-09T10:23Z', '2026-12-14T00:00Z'],
    ['0 0 29 2 *', '2026-12-09T10:23Z', '2028-02-29T00:00Z']
  ])('%s after %s', (schedule, after, expected) => {
    expect(next(schedule, after)).toBe(expected)
  })

  it('looks back, but never before the start', () => {
    expect(latest('*/10 * * * *', '2026-12-09T10:23Z')).toBe('2026-12-09T10:20Z')
    expect(latest('0 18 * * 1-5', '2026-12-09T10:23Z')).toBe('2026-12-08T18:00Z')
    const created = at('2026-12-09T10:00Z')
    expect(latest(DAILY, '2026-12-09T12:00Z', 'UTC', created)).toBeNull()
    expect(latest(DAILY, '2026-12-11T12:00Z', 'UTC', created)).toBe('2026-12-11T09:00Z')
    expect(latest(DAILY, '2026-12-09T09:59Z', 'UTC', created)).toBeNull()
    expect(next(DAILY, '2026-12-09T10:00Z', 'UTC', at('2027-01-01T00:00Z'))).toBe('2027-01-01T09:00Z')
  })

  it('reads hours and days on the zone of the automation', () => {
    expect(next(DAILY, '2026-12-09T00:00Z', 'Europe/Istanbul')).toBe('2026-12-09T06:00Z')
    expect(next(DAILY, '2026-12-09T00:00Z', 'America/New_York')).toBe('2026-12-09T14:00Z')
    // Saturday 01:00 UTC is still Friday in New York.
    expect(latest('0 20 * * 5', '2026-12-12T00:30Z', 'America/New_York')).toBe('2026-12-05T01:00Z')
    expect(latest('0 20 * * 5', '2026-12-12T02:00Z', 'America/New_York')).toBe('2026-12-12T01:00Z')
    expect(next('0 0 * * *', '2026-12-09T00:00Z', 'Asia/Kolkata')).toBe('2026-12-09T18:30Z')
  })
})

describe('daylight saving', () => {
  it.each([
    // New York 2026-03-08: 02:00 → 03:00. What is skipped runs as much later; the next day is back at its hour.
    ['30 2 * * *', '2026-03-08T05:00Z', 'America/New_York', ['2026-03-08T07:30Z', '2026-03-09T06:30Z']],
    // 2026-11-01: 02:00 → 01:00. A fixed time runs once, on the first pass.
    ['30 1 * * *', '2026-11-01T04:00Z', 'America/New_York', ['2026-11-01T05:30Z', '2026-11-02T06:30Z']],
    // Hourly follows the clock: the repeated hour twice, the skipped one not at all.
    ['FREQ=HOURLY;BYMINUTE=15', '2026-11-01T04:30Z', 'America/New_York', ['2026-11-01T05:15Z', '2026-11-01T06:15Z', '2026-11-01T07:15Z']],
    ['*/30 1-3 * * *', '2026-03-08T05:00Z', 'America/New_York', ['2026-03-08T06:00Z', '2026-03-08T06:30Z', '2026-03-08T07:00Z', '2026-03-08T07:30Z', '2026-03-09T05:00Z']],
    ['FREQ=DAILY;BYHOUR=2;BYMINUTE=30', '2026-03-29T00:00Z', 'Europe/Berlin', ['2026-03-29T01:30Z', '2026-03-30T00:30Z']],
    // Half an hour, at 02:00.
    ['15 2 * * *', '2026-10-03T12:00Z', 'Australia/Lord_Howe', ['2026-10-03T15:45Z', '2026-10-04T15:15Z']],
    // Midnight itself is skipped (Beirut 2026-03-29).
    ['0 0 * * *', '2026-03-28T12:00Z', 'Asia/Beirut', ['2026-03-28T22:00Z', '2026-03-29T21:00Z']]
  ])('%s after %s in %s', (schedule, after, zone, expected) => {
    const times: string[] = []
    for (let from = after; times.length < expected.length; from = times.at(-1)!) times.push(next(schedule, from, zone)!)
    expect(times).toEqual(expected)
    for (const [i, time] of expected.entries()) expect(latest(schedule, iso(at(time) + (i === expected.length - 1 ? 0 : 60))!, zone)).toBe(time)
  })

  it('converts as the platform does, everywhere and at any time', () => {
    const { Temporal } = globalThis as any
    if (!Temporal) throw new Error('this Node has no Temporal to compare with')
    const zones = ['America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'America/Santiago', 'Africa/Casablanca', 'Asia/Beirut', 'America/St_Johns', 'Pacific/Chatham', 'UTC']
    for (const name of zones) {
      const zone = Zone.of(name)
      for (let t = at('2026-01-01T00:00Z'); t < at('2027-01-01T00:00Z'); t += 5 * 3600 + 900) {
        const there = Temporal.Instant.fromEpochMilliseconds(t * 1000).toZonedDateTimeISO(name)
        expect(iso(zone.wall(t))).toBe(there.toPlainDateTime().toString({ smallestUnit: 'minute' }) + 'Z')
        const plain = Temporal.PlainDateTime.from(new Date(t * 1000).toISOString().slice(0, 19))
        expect(zone.at(t)).toBe(plain.toZonedDateTime(name, { disambiguation: 'compatible' }).epochMilliseconds / 1000)
      }
    }
  })
})

describe('in words', () => {
  it.each([
    ['FREQ=HOURLY;BYMINUTE=5', { kind: 'hourly', minute: 5 }],
    ['15 * * * *', { kind: 'hourly', minute: 15 }],
    [buildRrule('weekdays', 9, 0, 1), { kind: 'weekdays', hour: 9, minute: 0 }],
    ['0 9 * * 1-5', { kind: 'weekdays', hour: 9, minute: 0 }],
    ['30 8 * * *', { kind: 'daily', hour: 8, minute: 30 }],
    ['0 14 * * 4', { kind: 'weekly', hour: 14, minute: 0, day: 4 }],
    ['FREQ=WEEKLY;BYDAY=TU,TH,SA;BYHOUR=9', { kind: 'custom', value: 'FREQ=WEEKLY;BYDAY=TU,TH,SA;BYHOUR=9' }],
    ['0 9 1 * 1', { kind: 'custom', value: '0 9 1 * 1' }],
    ['0 9 * 1 *', { kind: 'custom', value: '0 9 * 1 *' }],
    ['*/10 * * * *', { kind: 'custom', value: '*/10 * * * *' }],
    ['nope', { kind: 'invalid' }]
  ])('%s', (text, expected) => {
    expect(describeSchedule(text)).toEqual(expected)
  })

  it('in English', () => {
    expect(['0 14 * * 4', '5 * * * *', '0 9 * * *', '0 9 * * 1-5', '1,2 * * * *', 'x'].map(labelEn)).toEqual(['Thursdays at 14:00', 'Hourly at :05', 'Daily at 09:00', 'Weekdays at 09:00', '1,2 * * * *', 'Invalid schedule'])
  })

  it.each<[string, number | null]>([['mon', 1], ['Sunday', 0], ['7', 0], ['TH', 4], ['tues', 2], ['8', null], ['monster', null], ['s', null]])('the day %s', (text, day) => {
    expect(parseDay(text)).toBe(day)
  })

  it('times and zones', () => {
    expect([parseTime('09:05'), parseTime('24:00'), parseTime('9')]).toEqual([[9, 5], null, null])
    for (const zone of ['Europe/Istanbul', '', ' UTC ']) checkZone(zone)
    for (const zone of ['Mars/Olympus', '+03:00']) expect(() => checkZone(zone)).toThrow('not a time zone')
  })
})

describe("this computer's zone", () => {
  const before = process.env.TZ
  afterEach(() => {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  })

  it('is used without a name', () => {
    process.env.TZ = 'America/New_York'
    expect(next('30 2 * * *', '2026-03-08T05:00Z', '')).toBe('2026-03-08T07:30Z')
    expect([localTime(at('2026-12-09T14:00Z')), localTime(0), localTime(NEVER)]).toEqual(['2026-12-09 09:00', '-', '-'])
  })
})
