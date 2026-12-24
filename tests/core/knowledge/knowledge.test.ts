import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lookUp, namesIn, packet, pathsIn } from '../../../src/core/knowledge/answers'
import { CodeIndex } from '../../../src/core/knowledge/code'
import { type CheckRun, Memory, type NewNote } from '../../../src/core/knowledge/memory'
import { Service } from '../../../src/core/knowledge/service'
import { useTemp } from '../util/temp'

const { at, write: writeTo } = useTemp()
const write = (file: string, text: string): string => writeTo(at(file), text)
let index: CodeIndex
let memory: Memory

const note = (more: Partial<NewNote>): NewNote => ({ kind: 'decision', title: '', text: '', files: [], commit: null, branch: null, session: null, ...more })
const keep = (more: Partial<NewNote>): number => memory.add(note(more), index.hashes(more.files ?? []))
const task = (text: string, more: object = {}) => ({ task: text, seen: [], changed: [], commit: 'abcdef0123456', ...more })

beforeEach(async () => {
  write('p/src/cart.ts', "import { price } from './price'\n\nexport class Cart {\n  add(item: Item): void {}\n  total(): number {\n    return price(this)\n  }\n}\n")
  write('p/src/price.ts', 'export function price(cart: unknown): number {\n  return 1\n}\n\nexport function discountFor(code: string): number {\n  return 0\n}\n')
  write('p/src/mail.ts', 'export function sendMail(to: string): void {}\n')
  write('p/tests/cart.test.ts', "import { Cart } from '../src/cart'\n")
  write('p/README.md', '# Shop\n\n## Discount codes\n')
  write('p/node_modules/x/index.js', 'export function price() {}\n')
  write('p/.gitignore', 'node_modules\n')
  index = new CodeIndex(at('p'), at('index/index.db'))
  memory = new Memory(at('memory/memory.db'))
  await index.refresh()
})
afterEach(() => {
  index.close()
  memory.close()
})

describe('the index', () => {
  it('knows what is in a file, who uses it and what tests it, and nothing git ignores', () => {
    expect(index.file('src/cart.ts')).toMatchObject({ lines: 8, uses: ['src/price.ts'], used_by: [], tests: ['tests/cart.test.ts'] })
    expect(index.file('src/price.ts')).toMatchObject({ used_by: ['src/cart.ts'], tests: [] })
    expect(index.symbols(['price'], 10).map(({ path }) => path)).toEqual(['src/price.ts'])
    expect(index.file('node_modules/x/index.js')).toBeNull()
  })

  it('reads again only what changed, and forgets what is gone', async () => {
    expect(await index.refresh()).toEqual({ read: 0, gone: 0, files: 5 })
    write('p/src/mail.ts', 'export function sendLetter(to: string): void {}\n')
    fs.rmSync(at('p/src/cart.ts'))
    expect(await index.refresh()).toMatchObject({ read: 1, gone: 1 })
    expect(index.symbols(['sendMail', 'Cart'], 10)).toEqual([])
    expect(index.symbols(['sendLetter'], 10)).toHaveLength(1)
    expect(index.file('src/price.ts')!.used_by).toEqual([])
    expect(index.relevant('cart total', 5).map((hit) => hit.path)).not.toContain('src/cart.ts')
  })

  it('takes a file written again with the same content for the same', async () => {
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(at('p/src/mail.ts'), later, later)
    expect(await index.refresh()).toMatchObject({ read: 0 })
  })

  it('follows an import to a file that came later', async () => {
    write('p/src/shop.ts', "import { stock } from './stock'\n")
    await index.refresh()
    expect(index.file('src/shop.ts')!.uses).toEqual([])
    write('p/src/stock.ts', 'export const stock = 1\n')
    await index.refresh()
    expect(index.file('src/shop.ts')!.uses).toEqual(['src/stock.ts'])
  })

  it('stays whole when two of Cosmo look at a folder at once', async () => {
    const both = [1, 2].map(() => new CodeIndex(at('p'), at('index/two.db')))
    const news = (text: string) => Array.from({ length: 12 }, (_, i) => write(`p/src/new${i}.ts`, `export const ${text}${i} = 1\n`))
    for (const text of ['one', 'other']) {
      news(text)
      await Promise.all(both.map((one) => one.refresh()))
      for (const one of both) expect(one.symbols([`${text}3`], 5).map(({ path }) => path)).toEqual(['src/new3.ts'])
    }
    for (const one of both) one.close()
  })

  it('is made anew when its file is broken, or from another version', async () => {
    index.close()
    for (const end of ['', '-wal', '-shm']) fs.rmSync(at(`index/index.db${end}`), { force: true })
    write('index/index.db', 'this is no database, and it is long enough to be read as one'.repeat(20))
    index = new CodeIndex(at('p'), at('index/index.db'))
    expect(await index.refresh()).toMatchObject({ read: 5 })
  })

  it('takes any words for a search, and none for an error', () => {
    for (const text of ['"', "' OR 1=1 --", 'a* AND (', '%', '\\', 'price" NEAR', '']) expect(() => [index.relevant(text, 5), index.symbols([text], 5), index.named([text])]).not.toThrow()
    expect(index.symbols(['%'], 5)).toEqual([])
  })
})

describe('where to begin', () => {
  it('finds names and paths in what was asked', () => {
    expect(namesIn('Let `price()` round, fix Cart.total() and parseHtml in snake_case for the Shop')).toEqual(['price', 'total', 'parseHtml', 'snake_case'])
    expect(pathsIn('See (src/cart.ts), README.md and src\\mail.ts:12.')).toEqual(['src/cart.ts', 'README.md', 'src\\mail.ts'])
  })

  it('shows the files a task is about with what is in them, and leaves the others out', () => {
    const text = packet(index, memory, task('Add discount codes to the cart: `discountFor` gets the code.'))!
    expect(text).toMatch(/^<project_context>\n.*\(abcdef012\)/)
    expect(text).toContain('src/price.ts (7 lines)')
    expect(text).toContain('  5-7 export function discountFor(code: string): number')
    expect(text).toContain('  4 Cart: add(item: Item): void')
    expect(text).toContain('used by src/cart.ts')
    expect(text).not.toContain('sendMail')
    expect(text.length).toBeLessThan(6300)
  })

  it('says nothing when there is nothing to say', () => {
    expect(packet(index, memory, task('Bonjour, comment allez-vous?'))).toBeNull()
  })

  it('stays small in a project of many large files', async () => {
    for (let n = 0; n < 40; n++) write(`p/src/order${n}.ts`, Array.from({ length: 80 }, (_, i) => `export function order${n}Step${i}(order: Order, step: number): void {}`).join('\n'))
    await index.refresh()
    expect(packet(index, memory, task('Every order has one step less'))!.length).toBeLessThan(6300)
    expect(lookUp(index, memory, 'order step').length).toBeLessThan(5100)
  })

  it('names what is changed and not committed', () => {
    expect(packet(index, memory, task('Fix the total of the cart', { changed: ['src/price.ts'] }))).toContain('Changed and not committed: src/price.ts')
  })
})

describe('the checks of a project', () => {
  const minutes = (n: number): number => Date.now() - n * 60_000
  const ran = (more: Partial<CheckRun> = {}): CheckRun => ({ folder: at('p'), command: 'npm test', whole: true, ok: true, counts: '5 passed', failures: '', at: minutes(4), ...more })
  const about = (): string => packet(index, memory, task('Fix the total of the cart'))!
  const old = (file: string): void => fs.utimesSync(at(file), 1, 1)

  it('are told with what came of them, and whether the code is another one since', async () => {
    for (const file of ['src/cart.ts', 'src/price.ts', 'src/mail.ts', 'tests/cart.test.ts', 'README.md']) old(`p/${file}`)
    await index.refresh()
    memory.checked(ran())
    memory.checked(ran({ command: 'npx tsc --noEmit', ok: false, counts: '', failures: "src/cart.ts(3,1): error TS2304: Cannot find name 'Item'.", at: minutes(120) }))
    memory.checked(ran({ command: 'npm test -- cart', whole: false }))
    expect(about()).toContain("How it is checked:\n  `npm test` passed 4 min ago (5 passed), no code changed since\n  `npx tsc --noEmit` failed 2 h ago, no code changed since\n    src/cart.ts(3,1): error TS2304: Cannot find name 'Item'.\n")
    expect(about()).not.toContain('-- cart')
    write('p/src/price.ts', 'export function price(): number {\n  return 2\n}\n')
    await index.refresh()
    expect(lookUp(index, memory, 'which tests fail')).toContain('`npm test` passed 4 min ago (5 passed), changed since: src/price.ts')
    expect(lookUp(index, memory, 'discountFor')).not.toContain('npm test')
  })

  it('of another worktree are named, without what came of them there', () => {
    memory.checked(ran({ folder: at('other'), ok: false, failures: 'Error: no' }))
    memory.checked(ran({ folder: at('third'), at: minutes(9) }))
    expect(about()).toContain('How it is checked:\n  `npm test`\n')
  })

  it('are kept with what came of them last, whoever tells it first', () => {
    memory.checked(ran({ ok: false, failures: 'Error: no', at: 200 }))
    expect(memory.checked(ran({ at: 100 }))).toMatchObject({ ok: false })
    expect(memory.checks(at('p'), 5)).toMatchObject([{ ok: false, at: 200, whole: true }])
  })

  it('leave what went wrong for a while with the files that were changed for it', async () => {
    const service = new Service()
    const place = { root: at('p'), index: at('index2'), memory: at('memory2') }
    const { folder: _, ...run } = ran()
    const wrong = (text: string) => ({ ...run, ok: false, failures: `FAIL cart\n${text}` })
    const work = { files: ['src/price.ts'], commit: null, branch: null, session: 'r1' }
    // Once is a slip.
    await service.checked(place, [wrong('Error: a slip'), run], work)
    await service.checked(place, [wrong('RangeError: Invalid currency code'), wrong('RangeError: Invalid currency code'), run], work)
    // It went wrong when the work began.
    await service.checked(place, [wrong('TypeError: rates of the bank')], { ...work, files: [] })
    await service.checked(place, [run], { ...work, files: ['src/cart.ts'] })
    expect(await service.lookUp(place, 'slip')).not.toContain('a slip')
    expect(await service.lookUp(place, 'invalid currency')).toContain('Went wrong earlier, until these files were changed: RangeError: Invalid currency code\n  FAIL cart\n  RangeError: Invalid currency code\n  (files: src/price.ts)')
    expect(await service.lookUp(place, 'rates of the bank')).toContain('(files: src/cart.ts)')
    service.close()
  })
})

describe('answers to a question', () => {
  it('a path, a name, words', () => {
    expect(lookUp(index, memory, 'src/cart.ts')).toBe('src/cart.ts (8 lines)\n  3-8 export class Cart\n  4 Cart: add(item: Item): void\n  5-7 Cart: total(): number\n  tests: tests/cart.test.ts')
    expect(lookUp(index, memory, 'discountFor')).toBe('src/price.ts:5-7 export function discountFor(code: string): number\nsrc/price.ts used by src/cart.ts')
    expect(lookUp(index, memory, 'who sends a mail to somebody')).toContain('src/mail.ts')
    expect(lookUp(index, memory, 'zebra')).toBe('Nothing found: search the files instead.')
  })
})

describe('what was decided and done', () => {
  it('is found again with the files it is about, and says when they changed since', async () => {
    keep({ title: 'Prices are whole cents', text: 'Floats gave wrong totals.', files: ['src/price.ts'] })
    keep({ kind: 'handoff', title: 'Mail', text: 'Letters are sent.', files: ['src/mail.ts'], session: 'r1' })
    const asked = task('Show the price with tax')
    expect(packet(index, memory, asked)).toContain('Decided: Prices are whole cents\n  Floats gave wrong totals.\n  (files: src/price.ts)')
    expect(packet(index, memory, asked)).not.toContain('Letters')
    write('p/src/price.ts', 'export function price(): bigint {\n  return 1n\n}\n')
    await index.refresh()
    expect(packet(index, memory, asked)).toContain('changed since, so check: src/price.ts')
  })

  it('a decision with the same title replaces the earlier one, and so does the work of the same session', () => {
    keep({ title: 'Tax is included', text: 'old' })
    keep({ title: 'tax is included', text: 'new' })
    expect(memory.latest('decision', 10).map(({ text }) => text)).toEqual(['new'])
    keep({ kind: 'handoff', title: 'Cart', text: 'half', session: 'r1' })
    keep({ kind: 'handoff', title: 'Cart, renamed', text: 'whole', session: 'r1' })
    keep({ kind: 'handoff', title: 'Cart', text: 'another', session: 'r2' })
    expect(memory.latest('handoff', 10).map(({ text }) => text)).toEqual(['another', 'whole'])
  })

  it('outlasts Cosmo', () => {
    keep({ title: 'Prices are whole cents' })
    memory.close()
    memory = new Memory(path.join(at('memory'), 'memory.db'))
    expect(memory.about('price in cents', 5)).toMatchObject([{ title: 'Prices are whole cents', files: [], hashes: [] }])
  })
})
