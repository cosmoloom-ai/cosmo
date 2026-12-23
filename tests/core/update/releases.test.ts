import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import '../util/sandbox'
import type { UpdatePrefs } from '../../../src/shared/prefs'
import { check, parseManifest, releasePage } from '../../../src/core/update/releases'
import { Refused } from '../../../src/core/update/signature'
import { VERSION } from '../../../src/core/version'
import { key, newKey, ReleaseServer, signature } from './fixtures'

const NOW = Date.parse('2026-06-10T00:00:00Z') / 1000
const DAY = 86_400
let server: ReleaseServer
beforeAll(async () => void (server = await ReleaseServer.start()))
afterAll(() => server.stop())
beforeEach(() => {
  server.files.clear()
  server.asked.length = 0
})

const look = (prefs: Partial<UpdatePrefs> = {}, keys = [key.publicKey]) => check({ mode: 'check', channel: 'stable', delay_days: 0, ...prefs }, NOW, keys)

describe('the stable channel', () => {
  it('offers the newest release', async () => {
    server.stable({ version: '9.0.0', notes: '# New' })
    expect(await look()).toMatchObject({ kind: 'available', offer: { version: '9.0.0', notes: '# New', published: Date.parse('2026-01-01T00:00:00Z') / 1000, page: `${server.url}/releases/tag/v9.0.0` } })
    expect(server.asked).toEqual([
      { path: '/releases/latest/download/latest.json', agent: `cosmo-desktop/${VERSION}` },
      { path: '/releases/latest/download/latest.json.sig', agent: `cosmo-desktop/${VERSION}` }
    ])
  })

  it.each([VERSION, '0.0.9', `${VERSION}-beta.1`])('never goes back, nor in place: %s', async (version) => {
    server.stable({ version, signed: null })
    expect(await look()).toEqual({ kind: 'up_to_date' })
  })
})

describe('the preview channel', () => {
  const preview = { channel: 'preview' } as const

  it('takes the highest version, prerelease or not, but no draft and none without a manifest', async () => {
    for (const version of ['9.1.0-beta.2', '9.0.0', '9.1.0-beta.10', '9.3.0']) server.release(`/v${version}`, { version })
    server.list([{ tag: 'v9.0.0' }, { tag: 'v9.1.0-beta.2' }, { tag: 'v9.1.0-beta.10' }, { tag: 'v9.2.0' }, { tag: 'v9.3.0', draft: true }])
    expect(await look(preview)).toMatchObject({ kind: 'available', offer: { version: '9.1.0-beta.10' } })
  })

  it("takes notes and date from the release's page when the manifest has none", async () => {
    server.release('/v9.0.0', { version: '9.0.0', notes: '', published: null })
    server.list([{ tag: 'v9.0.0', body: 'From the page', published_at: '2026-06-09T00:00:00Z' }])
    expect(await look(preview)).toMatchObject({ offer: { notes: 'From the page', published: NOW - DAY } })
  })

  it('refuses a newest release without a signature rather than offer an older one', async () => {
    server.release('/v9.0.0', { version: '9.0.0' })
    server.release('/v9.1.0', { version: '9.1.0', signed: null })
    server.list([{ tag: 'v9.0.0' }, { tag: 'v9.1.0' }])
    await expect(look(preview)).rejects.toThrow('the update to Cosmo 9.1.0 was refused: its release has no signature (latest.json.sig)')
  })

  it('has nothing when there is no release', async () => {
    server.list([])
    expect(await look(preview)).toEqual({ kind: 'up_to_date' })
  })
})

describe('the signature of a manifest', () => {
  it.each([
    ['missing', () => server.stable({ version: '9.0.0', signed: null }), 'has no signature'],
    ['by a stranger', () => server.stable({ version: '9.0.0', signed: signature(newKey().privateKey, 'x') }), 'not signed with'],
    ['of other bytes', () => server.files.set('/releases/latest/download/latest.json', server.stable({ version: '9.0.0' }).replace('News', 'Evil')), 'not signed with']
  ])('%s: the update is refused', async (_, release, why) => {
    release()
    const error = await look().catch((e: unknown) => e as Error)
    expect(error).toBeInstanceOf(Refused)
    expect((error as Error).message).toMatch(/^the update to Cosmo 9\.0\.0 was refused: /)
    expect((error as Error).message).toContain(why)
  })

  it('that could not be fetched is a failed check, no refusal', async () => {
    server.stable({ version: '9.0.0' })
    server.files.set('/releases/latest/download/latest.json.sig', (res) => void res.writeHead(503).end())
    const error = await look().catch((e: unknown) => e as Error)
    expect(error).not.toBeInstanceOf(Refused)
    expect((error as Error).message).toContain('latest.json.sig: HTTP 503')
  })

  it('is looked at also for an update that is held back', async () => {
    server.stable({ version: '9.0.0', signed: null, published: '2026-06-09T00:00:00Z' })
    await expect(look({ delay_days: 7 })).rejects.toThrow(Refused)
  })

  it('is not asked for by a build without keys', async () => {
    server.stable({ version: '9.0.0', signed: null })
    expect(await look({}, [])).toMatchObject({ kind: 'available' })
  })
})

describe('the update delay', () => {
  const published = '2026-06-08T00:00:00Z'
  const at = Date.parse(published) / 1000

  it.each<[string, Partial<UpdatePrefs>, string | null, object]>([
    ['holds a young release', { delay_days: 7 }, published, { kind: 'held', until: at + 7 * DAY }],
    ['ends', { delay_days: 2 }, published, { kind: 'available' }],
    ['holds a release without a date', { delay_days: 1 }, null, { kind: 'held', until: NOW + DAY }],
    ['is at most 90 days', { delay_days: 5000 }, published, { kind: 'held', until: at + 90 * DAY }],
    ['is never negative', { delay_days: -5 }, published, { kind: 'available' }],
    ['is skipped for the version the user chose', { delay_days: 7, skip_delay_for: '9.0.0' }, published, { kind: 'available' }],
    ['is not skipped for another one', { delay_days: 7, skip_delay_for: '8.0.0' }, published, { kind: 'held' }]
  ])('%s', async (_, prefs, date, expected) => {
    server.stable({ version: '9.0.0', published: date })
    expect(await look(prefs)).toMatchObject(expected)
  })
})

describe('a check that fails', () => {
  const at = '/releases/latest/download/latest.json'

  it('says where and why', async () => {
    await expect(look()).rejects.toThrow(`${server.url}${at}: HTTP 404`)
    server.files.set(at, (res) => void res.destroy())
    await expect(look()).rejects.toThrow(`${server.url}${at}: `)
    server.files.set(at, '<html>Sign in to the network</html>')
    await expect(look()).rejects.toThrow('latest.json: ')
  })

  it('does not take in a file without end', async () => {
    server.files.set(at, Buffer.alloc(9 << 20, ' '))
    await expect(look()).rejects.toThrow('larger than 8 MB')
  })

  it.each([
    ['{"schema":2,"version":"9.0.0"}', 'manifest schema 2 (this Cosmo reads 3)'],
    ['{"schema":3,"version":"soon"}', '"soon" is not a version'],
    ['{"schema":3,"version":"9.0.0","downloads":[{"kind":"archive"}]}', 'expected a string']
  ])('a manifest it cannot use: %s', (text, why) => {
    expect(() => parseManifest(text)).toThrow(why)
  })
})

it("knows a version's page", () => {
  expect(releasePage('v1.2.3')).toBe(`${server.url}/releases/tag/v1.2.3`)
})
