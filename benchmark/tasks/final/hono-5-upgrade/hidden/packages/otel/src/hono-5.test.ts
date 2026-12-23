// Written for this benchmark; not part of the Hono middleware repository.
import { readFileSync } from 'node:fs'
import { SpanStatusCode } from '@opentelemetry/api'
import type { DataPoint, Histogram } from '@opentelemetry/sdk-metrics'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import { createTestMeter, createTestTracer } from './test-utils'
import { httpInstrumentationMiddleware } from './index'

const hono: { version: string } = JSON.parse(
  readFileSync(`${import.meta.dirname}/../node_modules/hono/package.json`, 'utf8')
)

describe('With Hono 5', () => {
  const setup = (...more: MiddlewareHandler[]) => {
    expect(hono.version).toMatch(/^5\./)
    const { exporter, tracerProvider } = createTestTracer()
    const app = new Hono()
    app.use(httpInstrumentationMiddleware({ tracerProvider }), ...more)
    const span = async (path: string, init?: RequestInit) => {
      await app.request(path, init)
      const span = exporter.getFinishedSpans().at(-1)!
      return {
        name: span.name,
        route: span.attributes['http.route'],
        status: span.status.code,
      }
    }
    return { app, span }
  }

  it('the span has the route of the handler', async () => {
    const { app, span } = setup()
    app.get('/users/:id', (c) => c.text('user'))
    app.get('/users/*', (c) => c.text('others'))
    expect(await span('/users/1')).toMatchObject({
      name: 'GET /users/:id',
      route: '/users/:id',
    })
    expect(await span('/users/1/x')).toMatchObject({
      name: 'GET /users/*',
      route: '/users/*',
    })
  })

  it('the span has the route of a middleware that answers', async () => {
    const { app, span } = setup()
    app.use('/admin/*', async (c, next) => {
      if (!c.req.header('authorization')) {
        return c.text('no', 401)
      }
      await next()
      return undefined
    })
    app.get('/admin/users', (c) => c.text('users'))
    expect(await span('/admin/users')).toMatchObject({
      name: 'GET /admin/*',
      route: '/admin/*',
    })
    expect(await span('/admin/users', { headers: { authorization: 'x' } })).toMatchObject({
      name: 'GET /admin/users',
      route: '/admin/users',
    })
  })

  it('a middleware between them makes no difference', async () => {
    const { app, span } = setup(
      async (_, next) => {
        await next()
      },
      (_, next) => next()
    )
    app.get('/foo', (c) => c.text('foo'))
    expect(await span('/foo')).toMatchObject({
      name: 'GET /foo',
      route: '/foo',
    })
  })

  it('a handler that throws', async () => {
    const { app, span } = setup()
    app.onError((_, c) => c.text('sorry', 500))
    app.get('/bad/:id', () => {
      throw new Error('bad')
    })
    expect(await span('/bad/1')).toEqual({
      name: 'GET /bad/:id',
      route: '/bad/:id',
      status: SpanStatusCode.ERROR,
    })
  })

  it('the duration has the same route', async () => {
    expect(hono.version).toMatch(/^5\./)
    const { exporter, reader, meterProvider } = createTestMeter()
    const app = new Hono()
    app.use(httpInstrumentationMiddleware({ meterProvider, disableTracing: true }))
    app.get('/a/:id', (c) => c.text('a'))
    app.get('/a/*', (c) => c.text('other'))
    await app.request('/a/1')
    await reader.forceFlush()
    const metrics = exporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics))
    const duration = metrics.find((m) => m.descriptor.name === 'http.server.request.duration')!
    const points = duration.dataPoints as DataPoint<Histogram>[]
    expect(points.map((point) => point.attributes['http.route'])).toEqual(['/a/:id'])
  })
})
