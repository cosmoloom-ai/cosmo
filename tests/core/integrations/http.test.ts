import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import '../util/sandbox'
import { allPages, errorDetail, request, requestJson } from '../../../src/core/integrations/http'
import { FakeService } from './server'

let service: FakeService
beforeEach(async () => void (service = await FakeService.start()))
afterEach(() => service.stop())

const failure = (work: Promise<unknown>): Promise<any> => work.then(() => null, (e) => e)

describe('requests', () => {
  it('send what every service needs and give the body', async () => {
    service.on('/ok', { a: 1 })
    expect(await requestJson({ url: `${service.url}/ok`, headers: { Authorization: 'x' } })).toEqual({ a: 1 })
    expect(service.received[0]!.headers).toMatchObject({ 'user-agent': 'Cosmo', accept: 'application/json', authorization: 'x' })
  })

  it('say what went wrong', async () => {
    service.on('/refused', { message: 'nope' }, 401).on('/gone', {}, 404).on('/broken', {}, 500).on('/bad', { errorMessages: ['Field x'] }, 400).on('/html', '<html>')
    const cases: [string, string, string, number | null][] = [
      ['/refused', 'unauthorized', 'nope', 401],
      ['/gone', 'not_found', '', 404],
      ['/broken', 'api', 'HTTP 500', 500],
      ['/bad', 'api', 'HTTP 400: Field x', 400]
    ]
    for (const [path, kind, detail, status] of cases) expect(await failure(request({ url: service.url + path })), path).toMatchObject({ kind, detail, status })
    expect(await failure(requestJson({ url: `${service.url}/html` }))).toMatchObject({ kind: 'parse' })
    service.stop()
    const offline = await failure(request({ url: `${service.url}/x` }))
    expect(offline).toMatchObject({ kind: 'network', detail: expect.stringContaining('ECONNREFUSED') })
  })

  it('try again when the service is busy, but never repeat a write', async () => {
    let asked = 0
    service.reply('GET /busy', (_, res) => void (asked++ < 2 ? res.writeHead(503, { 'Retry-After': '0' }).end() : res.end('done')))
    service.on('POST /busy', '', 503)
    expect(await request({ url: `${service.url}/busy` })).toBe('done')
    expect(await failure(request({ method: 'POST', url: `${service.url}/busy`, json: {} }))).toMatchObject({ status: 503 })
    expect(service.received.map((r) => r.method)).toEqual(['GET', 'GET', 'GET', 'POST'])
  })

  it('does not wait longer than a request may take', async () => {
    service.reply('/later', { status: 429, headers: { 'Retry-After': '60' }, body: { message: 'slow down' } })
    expect(await failure(request({ url: `${service.url}/later` }))).toMatchObject({ detail: 'HTTP 429: slow down' })
    expect(service.received).toHaveLength(1)
  })

  it('follow redirects, leaving every credential behind at another host', async () => {
    const other = await FakeService.start()
    other.on('/log', 'the log')
    service.reply('/here', { status: 302, headers: { Location: '/there' }, body: '' }).on('/there', 'same')
    service.reply('/away', { status: 302, headers: { Location: `${other.url}/log` }, body: '' })
    const headers = { 'PRIVATE-TOKEN': 'secret' }
    expect(await request({ url: `${service.url}/here`, headers })).toBe('same')
    expect(service.received.at(-1)!.headers['private-token']).toBe('secret')
    expect(await request({ url: `${service.url}/away`, headers })).toBe('the log')
    expect(other.received[0]!.headers['private-token']).toBeUndefined()
    // A write is not sent somewhere else: the address in the settings is wrong.
    expect(await failure(request({ method: 'POST', url: `${service.url}/away`, headers, json: {} }))).toMatchObject({ detail: `HTTP 302: moved to ${other.url}/log` })
    other.stop()
  })

  it('keep the end of a long log, and refuse any other endless answer', async () => {
    const line = `${'x'.repeat(1023)}\n`
    service.reply('/long', (_, res) => {
      for (let i = 0; i < 11 * 1024; i++) res.write(line)
      res.end('the end')
    })
    const tail = await request({ url: `${service.url}/long`, tail: 2048 })
    expect(tail).toHaveLength(2048)
    expect(tail.endsWith('x\nthe end')).toBe(true)
    expect(await failure(request({ url: `${service.url}/long` }))).toMatchObject({ kind: 'network', detail: 'the answer is larger than 10 MB' })
  })

  it('refused tokens that get a sign-in page are refusals', async () => {
    service.on('/azure', '<html>Sign in</html>', 203)
    expect(await failure(request({ url: `${service.url}/azure` }))).toMatchObject({ kind: 'unauthorized' })
  })
})

it('reads the message in the errors of each service', () => {
  const cases: [string, string][] = [
    ['{"errorMessages":["Issue does not exist"],"errors":{}}', 'Issue does not exist'],
    ['{"errorMessages":[],"errors":{"summary":"You must specify a summary"}}', 'summary: You must specify a summary'],
    ['{"errors":[{"message":"Authentication required"}]}', 'Authentication required'],
    ['{"message":"401 Unauthorized"}', '401 Unauthorized'],
    ['{"message":{"title":["is too short"]}}', 'title: is too short'],
    ['{"error":{"message":"Bad token"}}', 'Bad token'],
    ['{"id":3}', ''],
    ['\nplain text\nmore', 'plain text'],
    ['<html>\n502</html>', '']
  ]
  for (const [body, detail] of cases) expect(errorDetail(body), body).toBe(detail)
})

it('reads pages until one is short or enough is there', async () => {
  const pages = (total: number) => async (n: number) => Array.from({ length: Math.max(0, Math.min(3, total - (n - 1) * 3)) }, (_, i) => (n - 1) * 3 + i)
  expect(await allPages(3, 100, pages(7))).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(await allPages(3, 5, pages(100))).toEqual([0, 1, 2, 3, 4])
})
