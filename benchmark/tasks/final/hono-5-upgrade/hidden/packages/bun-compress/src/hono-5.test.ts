// Written for this benchmark; not part of the Hono middleware repository.
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { compress } from './index'

const hono: { version: string } = JSON.parse(
  readFileSync(`${import.meta.dirname}/../node_modules/hono/package.json`, 'utf8')
)

describe('With Hono 5', () => {
  const ask = (method: string) => {
    expect(hono.version).toMatch(/^5\./)
    const app = new Hono()
    app.use(compress())
    app.get('/', (c) => c.text('a'.repeat(5000)))
    return app.request('/', { method, headers: { 'Accept-Encoding': 'gzip' } })
  }

  it('compresses the answer to GET', async () => {
    const res = await ask('GET')
    expect(res.headers.get('Content-Encoding')).toBe('gzip')
    expect((await res.arrayBuffer()).byteLength).toBeLessThan(1000)
  })

  it('leaves the answer to HEAD alone', async () => {
    expect((await ask('HEAD')).headers.get('Content-Encoding')).toBeNull()
  })
})
