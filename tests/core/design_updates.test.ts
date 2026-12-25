import { folder, read, write } from './util/sandbox'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { setTrusted } from '../../src/core/config/workspace_trust'
import * as diagrams from '../../src/core/diagrams'
import { applyAnswer, type Change, choicesOf, choose, CodeSeen, isCode, requestFor, undoOf } from '../../src/core/design_updates'
import { editsIn, replaced } from '../../src/core/design_updates/answer'
import { changesIn } from '../../src/core/design_updates/code_seen'
import { type Doc, documents } from '../../src/core/design_updates/documents'
import { matters } from '../../src/core/design_updates/matters'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })

let root = ''
let store: Store
beforeEach(() => {
  root = folder('shop')
  store = new Store(root)
  store.ensure()
  setTrusted(root, true)
})
const put = (file: string, text: string): string => write(path.join(root, file), text)

const CONTRACT = `openapi: 3.1.0
info: { title: Shop, version: 1.0.0 }
paths:
  /orders:
    get:
      operationId: listOrders
      responses:
        "200": { description: ok }
components:
  schemas:
    Order:
      type: object
      properties:
        id: { type: string }
        total: { type: number }
`
const PAGE = '<!doctype html><html><head><title>Cart</title></head><body><h1>Cart</h1>\n<button>Pay</button>\n</body></html>'

function design(): void {
  diagrams.save(store, '.cosmo/diagrams/orders.json', diagrams.Diagram.from({
    kind: 'uml-class', title: 'Orders',
    nodes: [{ id: 'Order', type: 'class', label: 'Order', position: { x: 40, y: 60 } }, { id: 'Voucher', type: 'class', label: 'Voucher', position: { x: 400, y: 60 } }],
    edges: [{ id: 'e1', source: 'Order', target: 'Voucher', type: 'association' }]
  }))
  put('contracts/shop.openapi.yaml', CONTRACT)
  screens.save(store, { ...screens.Screen.default(), title: 'Cart' }, PAGE)
}
const docsOf = (...parts: Doc['part'][]): Promise<Doc[]> => documents(store, root, parts)
const change = (path: string, text: string, how: Change['how'] = 'changed'): Change => ({ path, how, text })

describe('what the user turned on', () => {
  it('is off for every project at first, and kept for each by itself outside the repository', () => {
    expect(choicesOf(root)).toEqual({ diagrams: false, screens: false, contracts: false })
    choose(root, 'contracts', true)
    expect(choicesOf(root)).toEqual({ diagrams: false, screens: false, contracts: true })
    expect(choicesOf(folder('other')).contracts).toBe(false)
    choose(root, 'contracts', false)
    expect(choicesOf(root).contracts).toBe(false)
    expect(fs.readdirSync(store.root()), 'nothing of it is in the project').not.toContain('design-updates.json')
  })
})

describe('the code that was seen', () => {
  const since = async (seen: CodeSeen) => (await seen.since('diagrams', await seen.now()))?.changes.map(({ path, how }) => `${how} ${path}`)

  it('knows what changed since, in a folder that is no repository', async () => {
    put('src/order.ts', 'export interface Order {\n  id: string\n}\n')
    put('src/old.ts', 'export const old = 1\n')
    const seen = new CodeSeen(root, store)
    expect(await seen.since('diagrams', await seen.now()), 'never looked at').toBeNull()
    await seen.see(['diagrams'], await seen.now())
    expect(await since(seen)).toEqual([])
    put('src/order.ts', 'export interface Order {\n  id: string\n  total: number\n}\n')
    put('src/refund.ts', 'export class Refund {}\n')
    fs.rmSync(path.join(root, 'src/old.ts'))
    expect(await since(seen)).toEqual(['deleted src/old.ts', 'changed src/order.ts', 'new src/refund.ts'])
    expect((await seen.since('diagrams', await seen.now()))!.changes[1]!.text).toMatch(/^@@ .*\n[\s\S]*^\+ {2}total: number$/m)
    expect(await seen.since('screens', await seen.now()), 'each kind by itself').toBeNull()
    await seen.forget('diagrams')
    expect(await seen.since('diagrams', await seen.now())).toBeNull()
  })

  it('looks past tests, documents, what is built and mere spaces', async () => {
    const seen = new CodeSeen(root, store)
    put('src/a.ts', 'if (a) {\nb()\n}\n')
    await seen.see(['diagrams'], await seen.now())
    put('src/a.ts', 'if (a) {\n  b()\n}\n')
    for (const file of ['src/a.test.ts', 'tests/x.ts', 'node_modules/x/index.js', 'dist/a.js', 'docs/a.html', 'contracts/x.yaml', 'openapi.yaml', '.github/ci.yml', 'package-lock.json', 'README.md']) put(file, 'new')
    expect(await since(seen)).toEqual([])
    expect(['src/a.ts', 'db/init.sql', 'Dockerfile', 'web/index.html', 'package.json'].map(isCode)).toEqual([true, true, true, true, true])
  })

  it('sees into a repository inside the project, and leaves nothing in either', async () => {
    git(root, 'init', '-q', '-b', 'main')
    put('api/server.ts', 'export const a = 1\n')
    git(path.join(root, 'api'), 'init', '-q', '-b', 'main')
    const seen = new CodeSeen(root, store)
    await seen.see(['diagrams'], await seen.now())
    put('api/server.ts', 'export const a = 2\n')
    expect(await since(seen)).toEqual(['changed api/server.ts'])
    expect(git(root, 'for-each-ref')).toBe('')
    expect(git(root, 'ls-files')).toBe('')
  })

  it('takes a commit and a new branch as going on, and another branch as other code', async () => {
    git(root, 'init', '-q', '-b', 'main')
    put('a.ts', 'export const a = 1\n')
    git(root, 'add', 'a.ts')
    git(root, 'commit', '-qm', 'one')
    git(root, 'checkout', '-qb', 'side')
    put('side.ts', 'export const side = 1\n')
    git(root, 'add', 'side.ts')
    git(root, 'commit', '-qm', 'side')
    git(root, 'checkout', '-q', 'main')
    put('main.ts', 'export const main = 1\n')
    git(root, 'add', 'main.ts')
    git(root, 'commit', '-qm', 'two')
    const seen = new CodeSeen(root, store)
    await seen.see(['diagrams'], await seen.now())
    git(root, 'checkout', '-qb', 'feature')
    put('b.ts', 'export const b = 1\n')
    git(root, 'add', 'b.ts')
    git(root, 'commit', '-qm', 'three')
    expect(await since(seen)).toEqual(['new b.ts'])
    git(root, 'checkout', '-q', 'side')
    expect(await since(seen), 'it does not go on from there').toBeUndefined()
  })
})

it('reads the files of a diff with their names as they are', () => {
  const diff = 'diff --git a/my file.ts b/my file.ts\nindex 1..2 100644\n--- a/my file.ts\t\n+++ b/my file.ts\t\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/x.ts b/ğ.ts\nsimilarity index 100%\nrename from x.ts\nrename to ğ.ts\ndiff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n'
  expect(changesIn(diff)).toEqual([{ path: 'my file.ts', how: 'changed', text: '@@ -1 +1 @@\n-a\n+b' }, { path: 'ğ.ts', how: 'moved', text: '' }])
})

describe('what concerns a document', () => {
  it('is told by rules, without a model', async () => {
    design()
    const all = await docsOf('diagrams', 'screens', 'contracts')
    const by = (one: Change): string => (['diagrams', 'screens', 'contracts'] as const).filter((part) => matters(part, one, all.filter((doc) => doc.part === part))).join(' ')
    expect(by(change('src/math.ts', '@@ -1,3 +1,3 @@ export function sum() {\n   let n = 0\n-  n += 1\n+  n += 2'))).toBe('')
    expect(by(change('src/math.ts', '@@ -1 +1 @@\n-// one\n+// two about orders'))).toBe('')
    expect(by(change('src/math.ts', '@@ -1 +1,2 @@\n+export class Refund {'))).toBe('diagrams')
    expect(by(change('src/order.ts', '@@ -1,3 +1,4 @@ interface Order {\n   id: string\n+  total: number'))).toBe('diagrams contracts')
    // Inside a function, whatever it is called and whatever stands around it.
    expect(by(change('src/order.ts', '@@ -20,3 +20,3 @@ export class Order {\n   total(): number {\n-    for (const line of this.lines) sum += line.order.price\n+    for (const line of this.lines) sum += round(line.order.price)'))).toBe('')
    expect(by(change('src/order.go', '@@ -3,2 +3,3 @@ type Order struct {\n   Id string\n+  Total float64 `json:"total"`'))).toBe('diagrams contracts')
    expect(by(change('src/order.ts', '@@ -9 +9 @@ export function order() {\n-  return res.status(404)\n+  return res.status(410)'))).toBe('diagrams contracts')
    expect(by(change('src/server.ts', "@@ -9 +9,2 @@\n+  app.get('/stock', show)"))).toBe('contracts')
    expect(by(change('web/cart.tsx', '@@ -4 +4 @@\n-  <button>Pay</button>\n+  <button>Buy</button>'))).toBe('screens')
    expect(by(change('web/site.css', '@@ -1 +1 @@\n-.order { color: red }\n+.order { color: blue }'))).toBe('screens')
  })

  it('counts what goes on inside a function where a drawing shows how something goes on', async () => {
    diagrams.save(store, '.cosmo/diagrams/pay.json', diagrams.Diagram.from({ kind: 'flowchart', title: 'Paying', nodes: [{ id: 'a', type: 'start', label: 'Pay' }] }))
    const docs = await docsOf('diagrams')
    expect(matters('diagrams', change('src/pay.ts', '@@ -9 +9 @@\n-  if (total > 0) charge()\n+  if (total > 10) charge()'), docs)).toBe(true)
    expect(matters('diagrams', change('src/pay.ts', '@@ -9 +9 @@\n-  limit = 3\n+  limit = 4'), docs)).toBe(false)
  })

  it('leaves out drawings that are not about code, and what cannot be read', async () => {
    diagrams.save(store, '.cosmo/diagrams/plan.json', diagrams.Diagram.from({ kind: 'kanban', title: 'Plan', nodes: [{ id: 'a', type: 'column', label: 'A' }] }))
    put('contracts/broken.yaml', 'openapi: [')
    expect(await docsOf('diagrams', 'contracts')).toEqual([])
  })
})

describe('the request', () => {
  it('has the changes and the documents they are about, and none when nothing is', async () => {
    design()
    const order = change('src/order.ts', '@@ -1,3 +1,4 @@ interface Order {\n   id: string\n+  discount: number')
    const { prompt, docs } = (await requestFor(store, root, ['diagrams', 'contracts'], [order, change('src/math.ts', '@@ -1 +1 @@\n-  n += 1\n+  n += 2')]))!
    expect(docs.map(({ rel }) => rel)).toEqual(['.cosmo/diagrams/orders.json', 'contracts/shop.openapi.yaml'])
    expect(prompt).toContain('## src/order.ts (changed)\n@@ -1,3 +1,4 @@ interface Order {')
    expect(prompt).toContain('e1: Order -> Voucher')
    expect(prompt).toContain('GET /orders listOrders')
    expect(prompt).not.toMatch(/math\.ts|cart\.html/)
    expect(await requestFor(store, root, ['diagrams', 'contracts'], [change('src/math.ts', '@@ -1 +1 @@\n-  n += 1\n+  n += 2')])).toBeNull()
    expect(await requestFor(store, root, ['screens'], [order])).toBeNull()
  })

  it('stays short, however much changed', async () => {
    design()
    const files = Array.from({ length: 600 }, (_, n) => change(`src/part${n}.ts`, `@@ -0,0 +1,400 @@\n+export class Part${n} {\n${'+  const x = 1\n'.repeat(400)}+}`, 'new'))
    const { prompt } = (await requestFor(store, root, ['diagrams'], files))!
    expect(prompt.length).toBeLessThan(45_000)
    expect(prompt).toContain('+export class Part7 {')
    expect(prompt).toMatch(/and \d+ more/)
  })
})

describe('the answer', () => {
  const block = (rel: string, body: string): string => `<<<<<<< ${rel}\n${body}\n>>>>>>>\n`

  it('changes a diagram in part, keeps what it was, and leaves the rest where it is', async () => {
    design()
    const key = '.cosmo/diagrams/orders.json'
    const answer = block(key, JSON.stringify({ nodes: [{ id: 'Refund', type: 'class', label: 'Refund', data: { code: ['src/refund.ts'] } }], edges: [{ source: 'Order', target: 'Refund', type: 'association' }], remove: ['Voucher'] }))
    const { changed, failed } = await applyAnswer(store, root, await docsOf('diagrams'), `Here it is.\n${answer}`)
    expect([changed.map(({ rel }) => rel), failed]).toEqual([[key], []])
    const made = await diagrams.read(diagrams.pathOf(store, key))
    expect(made.nodes.map(({ id }) => id)).toEqual(['Order', 'Refund'])
    expect(made.nodes[0]!.position).toEqual({ x: 40, y: 60 })
    expect(made.edges.map(({ source, target }) => `${source} ${target}`)).toEqual(['Order Refund'])
    expect(diagrams.before(store, key)?.nodes).toHaveLength(2)
  })

  it('replaces lines of a contract and a page, and can take it back until somebody goes on with it', async () => {
    design()
    const docs = await docsOf('contracts', 'screens')
    const contract = block('contracts/shop.openapi.yaml', '        total: { type: number }\n=======\n        total: { type: number }\n        discount: { type: number }')
    const { changed, failed } = await applyAnswer(store, root, docs, `${contract}${block('.cosmo/ui/cart.html', '<button>Pay</button>\n=======\n<button>Buy</button>')}`)
    expect([changed.map(({ rel }) => rel), failed]).toEqual([['contracts/shop.openapi.yaml', '.cosmo/ui/cart.html'], []])
    const now = read(path.join(root, 'contracts/shop.openapi.yaml'))
    expect(now).toBe(CONTRACT.replace('number }\n', 'number }\n        discount: { type: number }\n'))
    expect(read(path.join(root, '.cosmo/ui/cart.html'))).toBe(PAGE.replace('Pay', 'Buy'))
    expect(undoOf(store, 'contracts/shop.openapi.yaml', now)).toBe(CONTRACT)
    expect(undoOf(store, 'contracts/shop.openapi.yaml', `${now}# mine\n`)).toBeNull()
  })

  it('writes nothing that would break a document, and no other file', async () => {
    design()
    put('src/a.ts', 'a\n')
    const docs = await docsOf('diagrams', 'contracts', 'screens')
    const { changed, failed } = await applyAnswer(store, root, docs, [
      block('src/a.ts', 'a\n=======\nb'), block('contracts/../src/a.ts', 'a\n=======\nb'),
      block('contracts/shop.openapi.yaml', 'openapi: 3.1.0\n=======\nopenapi: [3.1.0'), block('.cosmo/ui/cart.html', '</body></html>\n=======\n'), block('.cosmo/diagrams/orders.json', '{"nodes": [')
    ].join(''))
    expect(changed).toEqual([])
    expect(failed.map(({ doc }) => doc.rel).sort()).toEqual(['.cosmo/diagrams/orders.json', '.cosmo/ui/cart.html', 'contracts/shop.openapi.yaml'])
    expect(read(path.join(root, 'src/a.ts'))).toBe('a\n')
    expect(read(path.join(root, 'contracts/shop.openapi.yaml'))).toBe(CONTRACT)
    expect(read(path.join(root, '.cosmo/ui/cart.html'))).toBe(PAGE)
    expect((await applyAnswer(store, root, docs, 'NOTHING')).changed).toEqual([])
  })

  it('finds the lines whatever they end with, and only when they are there once', () => {
    expect(replaced('a\r\nb  \r\nc', 'b\n', 'x\ny\n')).toBe('a\r\nx\r\ny\r\nc')
    expect(replaced('a\nb\nc', 'b\n', '')).toBe('a\nc')
    expect(replaced('<p>one two</p>', 'two\n', 'three\n')).toBe('<p>one three</p>')
    expect(() => replaced('a\na', 'a\n', 'b\n')).toThrow('2 times')
    expect(() => replaced('a', 'z\n', 'b\n')).toThrow('not in it')
    expect(editsIn('<<<<<<< `a.yaml`\r\nx\r\n=======\r\ny\r\n>>>>>>> a.yaml\r\n')).toEqual([{ rel: 'a.yaml', old: 'x\r\n', next: 'y\r\n' }])
  })
})
