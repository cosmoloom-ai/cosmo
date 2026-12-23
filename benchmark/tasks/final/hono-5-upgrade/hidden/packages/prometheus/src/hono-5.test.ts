// Written for this benchmark; not part of the Hono middleware repository.
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { Registry } from 'prom-client'
import { prometheus } from './index'

const hono: { version: string } = JSON.parse(
  readFileSync(`${import.meta.dirname}/../node_modules/hono/package.json`, 'utf8')
)

describe('With Hono 5', () => {
  const setup = () => {
    expect(hono.version).toMatch(/^5\./)
    const registry = new Registry()
    const app = new Hono()
    app.use(prometheus({ registry }).registerMetrics)
    const labels = async (metric: string) => {
      const { values } = await registry.getSingleMetric(metric)!.get()
      const seen = values.map((value) => [value.labels['route'], value.labels['status']].join(' '))
      return [...new Set(seen)].sort()
    }
    return { app, labels }
  }

  it('the metrics have the route of the handler', async () => {
    const { app, labels } = setup()
    app.get('/users/:id', (c) => c.text('user'))
    app.get('/users/*', (c) => c.text('others'))
    await app.request('/users/1')
    await app.request('/users/1/x')
    await app.request('/nowhere')
    const expected = ['/* 404', '/users/* 200', '/users/:id 200']
    expect(await labels('http_requests_total')).toEqual(expected)
    expect(await labels('http_request_duration_seconds')).toEqual(expected)
  })

  it('the metrics have the route of a middleware that answers', async () => {
    const { app, labels } = setup()
    app.use('/admin/*', async (c) => c.text('no', 401))
    app.get('/admin/users', (c) => c.text('users'))
    await app.request('/admin/users')
    expect(await labels('http_requests_total')).toEqual(['/admin/* 401'])
  })

  it('a handler that throws', async () => {
    const { app, labels } = setup()
    app.onError((_, c) => c.text('sorry', 500))
    app.get('/bad/:id', () => {
      throw new Error('bad')
    })
    await app.request('/bad/1')
    expect(await labels('http_requests_total')).toEqual(['/bad/:id 500'])
  })
})
