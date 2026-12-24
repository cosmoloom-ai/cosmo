import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as contracts from '../../src/core/contracts'
import type { Body, Op } from '../../src/core/contracts'
import { readYaml } from '../../src/core/contracts/yaml'
import { turnsDuring } from './util/turns'

const fieldsOf = (b: Body): string[] => b.lines.map((l) => `${'  '.repeat(l.depth)}${l.name}${l.required ? '*' : ''}: ${l.ty}${l.note && ` — ${l.note}`}`)

const OPENAPI = `openapi: 3.1.0
info:
  title: Shop API
  version: 1.0
  description: Orders and items.
servers:
- url: https://api.example.com/v1
  description: production
tags:
  - name: Orders
    description: Order lifecycle
paths:
  /health:
    get:
      summary: Liveness
      responses:
        '204': { description: Alive }
  /orders/{orderId}:
    parameters:
      - name: orderId
        in: path
        schema: { type: string, format: uuid }
      - { name: page, in: query, schema: { type: string } }
    get:
      tags: [Orders]
      operationId: getOrder
      summary: Read an order
      deprecated: true
      x-cosmo-diagram: [containers#Api]
      x-cosmo-code: ['src/routes/orders.ts:42']
      parameters:
        - $ref: '#/components/parameters/Tenant'
        - { name: page, in: query, description: From 1, schema: { type: integer } }
      responses:
        200:
          description: The order
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '404':
          $ref: '#/components/responses/NotFound'
    post:
      tags: [Orders]
      requestBody: { $ref: '#/components/requestBodies/Order~1New' }
components:
  parameters:
    Tenant: { name: X-Tenant, in: header, required: true, schema: { type: string } }
  requestBodies:
    Order/New: { content: { application/json: { schema: { type: array, items: { $ref: '#/components/schemas/Line%20item' } } }, text/plain: {} } }
  responses:
    NotFound:
      description: Not found
      content:
        application/problem+json:
          schema: { type: object, properties: { title: { type: string } } }
  schemas:
    Order:
      type: object
      required: [id, lines]
      properties:
        id: { type: string, format: uuid }
        status: { type: string, enum: [open, paid], example: open }
        note: { type: [string, null] }
        lines:
          type: array
          items: { $ref: '#/components/schemas/Line item' }
        parent: { $ref: '#/components/schemas/Order', description: The order this one is a part of }
    Line item:
      type: object
      properties:
        sku: { type: string, description: Stock keeping unit, pattern: '^[A-Z]+$' }
    Payment:
      oneOf:
        - { type: object, title: Card, properties: { last4: { type: string } } }
        - $ref: '#/components/schemas/Line item'
    Paid:
      allOf: [{ $ref: '#/components/schemas/Payment' }, { type: object, properties: { at: { type: string, format: date-time } } }]
    Name: { type: string, description: A name }
`

describe('OpenAPI', () => {
  it('is read with its operations by tag, else by the first part of the path', async () => {
    const d = await contracts.parse(OPENAPI)
    expect([d.spec, d.spec_version, d.title, d.version, d.description, d.op_count, d.repaired]).toEqual(['openapi', 'OpenAPI 3.1.0', 'Shop API', '1.0', 'Orders and items.', 3, []])
    expect(d.servers).toEqual(['https://api.example.com/v1 — production'])
    expect(d.sections.map((s) => [s.title, s.description, s.ops.map((o) => `${o.method} ${o.path}`)])).toEqual([
      ['Orders', 'Order lifecycle', ['GET /orders/{orderId}', 'POST /orders/{orderId}']],
      ['/health', '', ['GET /health']],
    ])
    const get = d.sections[0]!.ops[0]!
    expect(get).toMatchObject({ id: 'getOrder', summary: 'Read an order', deprecated: true, diagrams: ['containers#Api'], code: ['src/routes/orders.ts:42'] })
    expect(get.params.map((p) => [p.name, p.location, p.required, p.ty, p.description])).toEqual([
      ['orderId', 'path', true, 'string (uuid)', ''], ['page', 'query', false, 'integer', 'From 1'], ['X-Tenant', 'header', true, 'string', ''],
    ])
    expect(get.responses.map((r) => [r.status, r.description, r.bodies.map((b) => b.title)])).toEqual([
      ['200', 'The order', ['application/json · Order']], ['404', 'Not found', ['application/problem+json']],
    ])
  })

  it('lists the fields of schemas, one that holds itself down to its name', async () => {
    const d = await contracts.parse(OPENAPI)
    const order = ['id*: string (uuid)', 'status: string — open | paid · e.g. open', 'note: string | null', 'lines*: Line item[]', '  sku: string — Stock keeping unit · pattern ^[A-Z]+$', 'parent: Order — The order this one is a part of']
    expect(d.schemas.map((s) => [s.title, fieldsOf(s)])).toEqual([
      ['Order', order],
      ['Line item', ['sku: string — Stock keeping unit · pattern ^[A-Z]+$']],
      ['Payment', ['(oneOf): object', '  last4: string', '(oneOf): Line item', '  sku: string — Stock keeping unit · pattern ^[A-Z]+$']],
      ['Paid', ['(oneOf): object', '  last4: string', '(oneOf): Line item', '  sku: string — Stock keeping unit · pattern ^[A-Z]+$', 'at: string (date-time)']],
      ['Name', [': string — A name']],
    ])
    const [get, post] = d.sections[0]!.ops as [Op, Op]
    expect(fieldsOf(get.responses[0]!.bodies[0]!)).toEqual(order)
    expect(post.request.map((b) => [b.title, fieldsOf(b)])).toEqual([['application/json', ['sku: string — Stock keeping unit · pattern ^[A-Z]+$']]])
  })

  it('may be Swagger 2, in JSON', async () => {
    const d = await contracts.parse(JSON.stringify({
      swagger: '2.0', info: { title: 'Old', version: 1 }, host: 'api.example.com', basePath: '/v1',
      paths: { '/pets': { post: { deprecated: false, parameters: [{ in: 'body', name: 'b', schema: { $ref: '#/definitions/Pet' } }, { in: 'query', name: 'ids', type: 'array', items: { type: 'integer', format: 'int64' }, required: true }], responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/Pet' } } } } } },
      definitions: { Pet: { type: 'object', properties: { __proto__x: { type: 'string' }, name: { type: 'string' } } } },
    }))
    const op = d.sections[0]!.ops[0]!
    expect([d.spec_version, d.version, d.servers, op.deprecated, op.request[0]!.title, op.params[0]!.ty, op.params[0]!.required, op.responses[0]!.bodies[0]!.title]).toEqual(
      ['Swagger 2.0', '1', ['api.example.com/v1'], false, 'body · Pet', 'integer (int64)[]', true, 'Pet'])
  })

  it('may be odd anywhere', async () => {
    const d = await contracts.parse('openapi: 3.1.0\ninfo: none\ntags: x\nservers: {}\npaths:\n  /a: { get: null, post: { parameters: {}, responses: [1], tags: a } }\n  /b: { $ref: "#/gone" }\n  /c: { get: { parameters: [{ $ref: "#/paths/~1c/get/parameters/0" }], responses: { x: 1 } } }\ncomponents: { schemas: { constructor: { type: object }, A: { $ref: "#/components/schemas/A" } } }')
    expect([d.title, d.op_count, d.schemas.map((s) => s.title)]).toEqual(['', 3, ['constructor', 'A']])
    await expect(contracts.parse('just: yaml')).rejects.toThrow('neither an OpenAPI nor an AsyncAPI document')
    await expect(contracts.parse('- a\n')).rejects.toThrow('no top-level mapping')
    await expect(contracts.parse('')).rejects.toThrow('no top-level mapping')
  })
})

const ASYNCAPI = `asyncapi: 3.0.0
info: { title: Events, version: 0.1.0 }
servers:
  bus: { host: 'broker:5672', protocol: amqp, pathname: /v }
channels:
  audit:
    address: audit.changed
    messages:
      Changed: { payload: { type: object, properties: { id: { type: string } } } }
  orderPlaced:
    address: orders.placed
    description: Orders as they come
    messages:
      OrderPlaced: { $ref: '#/components/messages/OrderPlaced' }
operations:
  publishOrderPlaced:
    action: send
    channel: { $ref: '#/channels/orderPlaced' }
    messages: [{ $ref: '#/channels/orderPlaced/messages/OrderPlaced' }]
    summary: An order was placed
    x-cosmo-requirements: [R-007]
components:
  messages:
    OrderPlaced:
      contentType: application/json
      summary: Once an order
      payload:
        schemaFormat: application/schema+json
        schema: { type: object, required: [order_id], properties: { order_id: { type: string } } }
`

describe('AsyncAPI', () => {
  it('3 has its operations under the channels', async () => {
    const d = await contracts.parse(ASYNCAPI)
    expect([d.spec, d.spec_version, d.servers, d.op_count]).toEqual(['asyncapi', 'AsyncAPI 3.0.0', ['bus: amqp://broker:5672/v'], 1])
    expect(d.sections.map((s) => [s.title, s.description, s.ops.map((o) => [o.method, o.id, o.summary, o.messages.map((m) => [m.title, fieldsOf(m)])])])).toEqual([
      ['audit.changed', '', [['CHANNEL', '', '', [['Changed', ['id: string']]]]]],
      ['orders.placed', 'Orders as they come', [['SEND', 'publishOrderPlaced', 'An order was placed', [['OrderPlaced · application/json', [':  — Once an order', 'order_id*: string']]]]]],
    ])
    expect(d.schemas.map((s) => s.title)).toEqual(['OrderPlaced · application/json'])
  })

  it('2 has them in the channels', async () => {
    const d = await contracts.parse(
      "asyncapi: '2.6.0'\nservers: { p: { url: 'wss://x.test', protocol: wss } }\nchannels:\n  user/signedup:\n    subscribe:\n      summary: A user signed up\n      message:\n        payload: {type: object, properties: {email: {type: string, format: email}}}\n    publish:\n      message: { oneOf: [{ name: A }, { name: B }] }\n")
    expect(d.servers).toEqual(['p: wss://x.test'])
    expect(d.sections[0]!.ops.map((o) => [o.method, o.path, o.messages.map((m) => m.title)])).toEqual([['PUBLISH', 'user/signedup', ['A', 'B']], ['SUBSCRIBE', 'user/signedup', ['']]])
    expect(d.sections[0]!.ops[1]!.messages[0]!.lines[0]!.ty).toBe('string (email)')
  })
})

describe('YAML', () => {
  const read = async (text: string): Promise<[unknown, number[]]> => {
    const { value, repaired } = await readYaml(text)
    return [value, repaired]
  }

  it.each<[string, string, unknown, number[]]>([
    ['braces in inline text', 'x: 1\nschema: { type: string, description: a {b} c }', { x: '1', schema: { type: 'string', description: 'a {b} c' } }, [2]],
    ['several lines at once', 'a: { d: GET /i/{id}/x, r: yes }\nb: { c: it\'s [x] }\nok: {a: 1}', { a: { d: 'GET /i/{id}/x', r: 'yes' }, b: { c: "it's [x]" }, ok: { a: '1' } }, [1, 2]],
    ['a colon or a hash in inline text', 'a: { description: Note: see it, n: { summary: see #4 } }', { a: { description: 'Note: see it', n: { summary: 'see #4' } } }, [1]],
    ['a colon in text', 'summary: Note: see it # really\nb:\n  - description: `x` does', { summary: 'Note: see it', b: [{ description: '`x` does' }] }, [1, 3]],
    ['a property named like a text', 'summary: Note: x\np:\n  name: { type: string, maxLength: 9 }\n  title: { type: string,\n    x: 1 }\n  example: [a, b]', { summary: 'Note: x', p: { name: { type: 'string', maxLength: '9' }, title: { type: 'string', x: '1' }, example: ['a', 'b'] } }, [1]],
    ['a wrong text in such a property', 'name: { type: string, description: GET /a/{id} }\ntitle: \'{id} of {x}\'\nsummary: {id} of {x}', { name: { type: 'string', description: 'GET /a/{id}' }, title: '{id} of {x}', summary: '{id} of {x}' }, [1, 3]],
    ['the text of a block stays', 'a: { d: a{b} }\nt: |\n  x: { d: a{b} }\nz: 1', { a: { d: 'a{b}' }, t: 'x: { d: a{b} }\n', z: '1' }, [1]],
    ['merge keys', 'b: &b { x: 1 }\nc: { <<: *b, y: 2 }', { b: { x: '1' }, c: { x: '1', y: '2' } }, []],
    ['a document mark', '%YAML 1.2\n# c\n---\na: 1\n---\nb: 2', { a: '1' }, []],
  ])('%s', async (_, text, value, repaired) => expect(await read(text)).toEqual([value, repaired]))

  it.each([
    ['ok: 1\nx: } description: y {\n', 'line 2'],
    ['a: 1\nb: [1, 2\nc: 3\n', /not valid YAML: .*line [23]/],
    ['a: 1\na: 2', 'line 2'],
    ['a: *gone', 'not valid YAML'],
  ])('%j says where it is wrong', async (text, message) => {
    await expect(readYaml(text)).rejects.toThrow(message)
  })

  const large = (n: number, line = (i: number): string => `      summary: Thing ${i}`): string =>
    `openapi: 3.1.0\n# all of them\npaths:\n${Array.from({ length: n }, (_, i) => `  /t${i}/{id}:\n    get:\n${line(i)}\n      responses: { 200: { description: ok } }\n`).join('')}components:\n  schemas:\n    A: { type: object }\n`

  it('is the same in pieces', async () => {
    const { value, repaired } = await readYaml(large(3000))
    const paths = Object.entries((value as { paths: Record<string, { get: { summary: string } }> }).paths)
    expect([paths.length, paths[2999]![0], paths[2999]![1].get.summary, repaired, Object.keys(value as object)]).toEqual([3000, '/t2999/{id}', 'Thing 2999', [], ['openapi', 'paths', 'components']])
  })

  it('names the lines of a large file', async () => {
    const wrong = (i: number): string => (i % 500 === 499 ? '      x: { description: a {b} }' : '      summary: ok')
    expect((await readYaml(large(3000, wrong))).repaired).toEqual([499, 999, 1499, 1999, 2499, 2999].map((i) => 4 + i * 4 + 2))
    await expect(readYaml(large(3000, (i) => (i === 2000 ? '      - [x: }' : '      summary: ok')))).rejects.toThrow(/line 800[6-8]\)/)
    await expect(readYaml(`${large(3000)}paths: {}\n`)).rejects.toThrow('the key paths is there twice')
  })

  it('leaves room for other work', async () => {
    const text = large(20_000)
    expect(await turnsDuring(() => readYaml(text))).toBeGreaterThan(5)
  })
})

it('lists the contracts of a workspace by what they are', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  try {
    fs.mkdirSync(path.join(dir, 'contracts/v2'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'contracts/.old'))
    const files = {
      'contracts/openapi.yaml': `# ${'license '.repeat(700)}\n${OPENAPI}\n# see asyncapi: too`, 'contracts/bus.asyncapi.yaml': ASYNCAPI, 'contracts/shared.yml': 'about: openapi and asyncapi', 'contracts/notes.md': 'openapi: 1',
      'contracts/v2/api.json': '{"info":{"title":"asyncapi"},"swagger":"2.0","paths":{}}', 'contracts/.old/x.yaml': OPENAPI, 'openapi.json': '{"openapi":"3.0.0"}', 'other.yaml': OPENAPI,
    }
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text)
    fs.symlinkSync(path.join(dir, 'gone.yaml'), path.join(dir, 'contracts/gone.yaml'))
    expect((await contracts.list(dir)).map((c) => `${c.rel} ${c.name} ${c.spec}`)).toEqual([
      'contracts/bus.asyncapi.yaml bus.asyncapi.yaml asyncapi', 'contracts/openapi.yaml openapi.yaml openapi', 'contracts/shared.yml shared.yml other', 'contracts/v2/api.json api.json openapi', 'openapi.json openapi.json openapi',
    ])
    const [text, doc] = await contracts.read(path.join(dir, 'contracts/v2/api.json'))
    expect([text, doc.spec_version]).toEqual([files['contracts/v2/api.json'], 'Swagger 2.0'])
    expect(await contracts.list(path.join(dir, 'gone'))).toEqual([])
    fs.writeFileSync(path.join(dir, 'big.yaml'), Buffer.alloc(8 * 1024 * 1024 + 1))
    await expect(contracts.read(path.join(dir, 'big.yaml'))).rejects.toThrow('too large')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
