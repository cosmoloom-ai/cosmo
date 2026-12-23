// Written for this benchmark; not part of the Hono middleware repository.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8')
const packages = readdirSync(join(root, 'packages')).filter((name) =>
  existsSync(join(root, 'packages', name, 'package.json'))
)

// The ranges before the upgrade.
const peers: Record<string, string> = {
  'ajv-validator': '>=3.9.0',
  'arktype-validator': '>=3.0.0',
  'auth-js': '>=3.0.0',
  'bun-compress': '>=4.0.0',
  'bun-transpiler': '>=4.0.0',
  capnweb: '>=4.0.0',
  casbin: '>=4.5.11',
  'class-validator': '>=3.9.0',
  'clerk-auth': '>=3.0.0',
  'cloudflare-access': '>=4.0.0',
  'conform-validator': '>=4.5.1',
  'effect-validator': '>=4.4.13',
  'esbuild-transpiler': '>=3.9.2',
  'event-emitter': '>=4.0.0',
  'firebase-auth': '>=4.0.0',
  'graphql-server': '>=3.0.0',
  hello: '>=4.0.0',
  inertia: '>=4.0.0',
  mcp: '*',
  'medley-router': '>=3.8.0',
  'oauth-providers': '>=3.0.0',
  'oidc-auth': '>=3.0.0',
  otel: '>=4.0.0',
  prometheus: '>=3.0.0',
  'react-compat': '>=4.5.0',
  'react-renderer': '>=4.0.0',
  sentry: '>=3.0.0',
  session: '>=4.0.0',
  'ssg-plugins-essential': '>=4.8.0',
  'standard-validator': '>=4.11.2',
  'structured-logger': '>=4.0.0',
  'stytch-auth': '>=3.0.0',
  'swagger-editor': '>=4.0.0',
  'swagger-ui': '>=4.0.0',
  'trpc-server': '>=4.0.0',
  tsyringe: '>=4.0.0',
  'typebox-validator': '>=3.9.0',
  'typedriver-validator': '>=3.9.0',
  'typia-validator': '>=3.9.0',
  'ua-blocker': '>=4.0.0',
  'valibot-validator': '>=3.9.0',
  'zod-openapi': '>=4.10.0',
  'zod-validator': '>=4.11.2',
}

describe('The move to Hono 5', () => {
  it('all packages are developed with Hono 5', () => {
    const others = ['.', ...packages.map((name) => `packages/${name}`)].filter((dir) => {
      const range = JSON.parse(read(dir, 'package.json')).devDependencies?.hono
      return range !== undefined && !/^\^5\./.test(range)
    })
    expect(others).toEqual([])
    expect(JSON.parse(read('package.json')).devDependencies.hono).toMatch(/^\^5\./)
  })

  it('Hono 5 is installed, in all packages the same version', () => {
    const versions = new Set(
      ['.', ...Object.keys(peers).map((name) => `packages/${name}`)]
        .map((dir) => join(dir, 'node_modules/hono/package.json'))
        .filter((file) => existsSync(join(root, file)))
        .map((file) => JSON.parse(read(file)).version as string)
    )
    expect(versions.size).toBe(1)
    expect([...versions][0]).toMatch(/^5\./)
  })

  it('the Readmes import nothing that Hono 5 does not have', () => {
    const gone =
      /from ['"]hono\/(aws-lambda|bun|cloudflare-pages|cloudflare-workers|deno|lambda-edge|netlify|service-worker|vercel)['"]|\bapp\.fire\(\)/
    const wrong = packages.filter(
      (name) =>
        existsSync(join(root, 'packages', name, 'README.md')) &&
        gone.test(read('packages', name, 'README.md'))
    )
    expect(wrong).toEqual([])
  })
})

it('The packages still accept the versions of Hono that they accepted', () => {
  const ranges = Object.fromEntries(
    packages
      .map((name) => [
        name,
        JSON.parse(read('packages', name, 'package.json')).peerDependencies?.hono,
      ])
      .filter(([, range]) => range !== undefined)
  )
  expect(ranges).toEqual(peers)
})
