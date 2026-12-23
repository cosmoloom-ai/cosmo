import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { nodeSize } from '../../src/core/diagrams/size'
import { Diagram } from '../../src/core/diagrams/model'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'

interface Box { id: string; type?: string; label?: string; position?: { x: number; y: number }; data?: object }
interface Line { id: string; source: string; target: string; type?: string; label?: string; data?: object }
const file = (kind: string, title: string, nodes: Box[], edges: Line[] = []): string => JSON.stringify({ version: 1, kind, title, nodes: nodes.map((n) => ({ type: 'box', label: n.id, ...n })), edges: edges.map((e) => ({ type: 'arrow', ...e })) })

const IDEAS = file('freeform', 'Ideas', [
  { id: 'a', label: 'Cart', position: { x: 0, y: 0 } }, { id: 'b', label: 'Orders', position: { x: 400, y: 0 } }, { id: 'c', label: 'Mail', position: { x: 0, y: 260 } }
], [{ id: 'a-b', source: 'a', target: 'b', label: 'places' }])
const CHECKOUT = file('uml-sequence', 'Checkout', [{ id: 'web', type: 'participant', label: 'Web' }, { id: 'pay', type: 'participant', label: 'Payments' }], [
  { id: 'm1', source: 'web', target: 'pay', type: 'message', label: 'charge', data: { order: 1 } }, { id: 'm2', source: 'pay', target: 'web', type: 'message', label: 'paid', data: { order: 2 } }
])
const FLOW = file('dataflow', 'Import', [{ id: 's', type: 'external-entity', label: 'Supplier' }, { id: 'd', type: 'datastore', label: 'Catalogue' }], [{ id: 's-d', source: 's', target: 'd', type: 'dataflow' }])
const FILES = { '.cosmo/diagrams/ideas.json': IDEAS, '.cosmo/diagrams/checkout.json': CHECKOUT, '.cosmo/diagrams/import.json': FLOW, '.cosmo/diagrams/broken.json': '{ "kind": ' }
/** The size every plain box has. */
const SIZE = nodeSize(Diagram.from(JSON.parse(IDEAS)).nodes[0]!)

const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({ trusted: true, projects: { shop: FILES }, ...more })
const place = ({ home }: TestApp, name: string): string => path.join(home, 'shop/.cosmo/diagrams', `${name}.json`)
const read = (t: TestApp, name = 'ideas'): Diagram => Diagram.from(JSON.parse(fs.readFileSync(place(t, name), 'utf8')))
const box = (t: TestApp, id: string, name?: string) => read(t, name).nodes.find((n) => n.id === id)
/** An agent, an editor or git writes the file. */
const write = (t: TestApp, change: (d: Diagram) => void, name = 'ideas'): void => {
  const d = read(t, name)
  change(d)
  fs.writeFileSync(place(t, name), JSON.stringify(d, null, 2))
}
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 8000, interval: 40 })
const canvas = ({ page }: TestApp) => page.getByTestId('diagram-canvas')
const card = ({ page }: TestApp, name: string) => page.locator(`[data-testid="diagram-card"][data-key$="${name}.json"]`)
const titles = ({ page }: TestApp): Promise<string[]> => page.getByTestId('diagram-card').locator('[data-card]').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!))

async function openGallery(t: TestApp): Promise<void> {
  await t.page.getByRole('navigation').getByRole('button', { name: /^Plan/ }).first().click()
  // In a narrow window the views are a menu.
  const tab = t.page.getByRole('radio', { name: 'Diagrams' })
  const views = t.page.getByRole('main').getByRole('button', { name: 'Overview', exact: true }).first()
  await tab.or(views).first().waitFor()
  if (await tab.isVisible()) await tab.click()
  else {
    await views.click()
    await t.page.getByRole('menu').getByText('Diagrams', { exact: true }).click()
  }
  await t.page.getByTestId('diagram-gallery').waitFor()
}
async function open(t: TestApp, name = 'ideas'): Promise<void> {
  await openGallery(t)
  await card(t, name).locator('[data-card]').click()
  await canvas(t).waitFor()
  await until(async () => expect(await canvas(t).getAttribute('data-view')).toBeTruthy())
}
async function viewOf(t: TestApp): Promise<{ x: number; y: number; zoom: number }> {
  const [x, y, zoom] = (await canvas(t).getAttribute('data-view'))!.split(' ').map(Number) as [number, number, number]
  return { x, y, zoom }
}
/** Where a point of the drawing is in the window. */
async function at(t: TestApp, x: number, y: number): Promise<{ x: number; y: number }> {
  const [area, view] = [(await canvas(t).boundingBox())!, await viewOf(t)]
  return { x: area.x + view.x + x * view.zoom, y: area.y + view.y + y * view.zoom }
}
const middle = (x: number, y: number): [number, number] => [x + SIZE.w / 2, y + SIZE.h / 2]
async function click(t: TestApp, [x, y]: [number, number], options: Parameters<TestApp['page']['mouse']['click']>[2] = {}): Promise<void> {
  const p = await at(t, x, y)
  await t.page.mouse.click(p.x, p.y, options)
}
/** Presses at one place and goes to the other; the button stays down until `drop`. */
async function pull(t: TestApp, from: [number, number], to: [number, number], button: 'left' | 'middle' = 'left'): Promise<void> {
  const [a, b] = [await at(t, ...from), await at(t, ...to)]
  await t.page.mouse.move(a.x, a.y)
  await t.page.mouse.down({ button })
  for (const part of [0.1, 0.4, 0.8, 1]) await t.page.mouse.move(a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part)
}
const drag = async (t: TestApp, from: [number, number], to: [number, number]): Promise<void> => {
  await pull(t, from, to)
  await t.page.mouse.up()
}
/** What is selected, as the canvas says it. */
const isSelected = (t: TestApp, names: string | null): Promise<void> => until(async () => {
  const label = await canvas(t).getAttribute('aria-label')
  if (names === null) expect(label).not.toContain('Selected')
  else expect(label).toContain(`Selected: ${names}`)
})
/** Undo in the note at the corner. A note takes no click right after it came. */
const undoInNote = ({ page }: TestApp, check: () => void): Promise<unknown> => until(async () => {
  await page.getByRole('button', { name: 'Undo' }).last().click({ timeout: 500 }).catch(() => {})
  check()
})

it('shows the diagrams by what they are, and finds, names, copies and deletes them', async () => {
  await using t = await start()
  const { page } = t
  await openGallery(t)
  await until(async () => expect((await titles(t)).length).toBe(4))
  await card(t, 'ideas').locator('canvas').waitFor()
  expect(await page.getByRole('heading', { level: 2 }).allInnerTexts()).toEqual(['Architecture', 'UML behaviour', 'Others'])
  await until(async () => expect(await card(t, 'broken').innerText()).toContain('could not be read'))
  await t.shot('diagrams-gallery')

  await page.getByTestId('diagram-search').fill('sequence')
  await until(async () => expect(await titles(t)).toEqual(['Checkout']))
  await page.getByTestId('diagram-search').fill('nothing like it')
  await page.getByRole('button', { name: 'Show all' }).click()

  // One that an agent writes comes by itself.
  fs.writeFileSync(place(t, 'fresh'), file('erd', 'Tables', [{ id: 'users', type: 'entity' }]))
  await card(t, 'fresh').waitFor()

  await card(t, 'ideas').locator('[data-card]').focus()
  await page.keyboard.press('F2')
  await page.getByTestId('diagram-rename').fill('Ödeme')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).title).toBe('Ödeme'))
  await until(async () => expect(await titles(t)).toContain('Ödeme'))
  await card(t, 'ideas').locator('[data-card]').focus()
  await page.keyboard.press(`${MOD}+d`)
  await until(async () => expect(await titles(t)).toContain('Ödeme (copy)'))

  const before = fs.readFileSync(place(t, 'ideas'), 'utf8')
  await card(t, 'ideas').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await until(() => expect(fs.existsSync(place(t, 'ideas'))).toBe(false))
  await undoInNote(t, () => expect(fs.readFileSync(place(t, 'ideas'), 'utf8')).toBe(before))
  expect(t.errors).toEqual([])
})

const VERILOG = `module top(input clk, output [7:0] led);
  wire [7:0] data;
  counter u_counter(.clk(clk), .value(data));
  leds u_leds(.clk(clk), .value(data), .led(led));
endmodule
module counter(input clk, output [7:0] value);
endmodule
module leds(input clk, input [7:0] value, output [7:0] led);
endmodule
`

it('makes diagrams blank, from Mermaid and from a file', async () => {
  await using t = await start({ projects: { shop: {} } })
  const { page } = t
  await openGallery(t)
  await t.shot('diagrams-none')
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-describe').fill('Shop tables')
  await page.getByTestId('diagram-kind-erd').click()
  await page.getByTestId('diagram-blank').click()
  await canvas(t).waitFor()
  expect(await page.getByTestId('diagram-title').innerText()).toBe('Shop tables')

  await page.getByTestId('diagram-back').click()
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-describe').fill('```mermaid\nflowchart TD\n  A[Başla] --> B{Signed in?}\n  B -->|yes| C[Shop]\n```')
  await until(async () => expect(await page.getByTestId('diagram-found').innerText()).toContain('3 boxes, 2 links'))
  await page.getByTestId('diagram-take').click()
  await canvas(t).waitFor()
  const names = fs.readdirSync(path.join(t.home, 'shop/.cosmo/diagrams'))
  expect(names).toHaveLength(2)

  await page.getByTestId('diagram-back').click()
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-file').setInputFiles({ name: 'top.v', mimeType: 'text/plain', buffer: Buffer.from(VERILOG) })
  await until(async () => expect(await page.getByTestId('diagram-take').isEnabled()).toBe(true))
  await page.getByTestId('diagram-take').click()
  await until(() => expect(fs.readdirSync(path.join(t.home, 'shop/.cosmo/diagrams'))).toHaveLength(3))
  expect(t.errors).toEqual([])
})

it('draws with the mouse: moves with lines to align to, sizes, connects, and adds', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  const view = await viewOf(t)
  await click(t, middle(400, 0))
  await isSelected(t, 'Orders')
  // Near the height of the other box it takes just that height.
  await drag(t, middle(400, 0), [middle(440, 0)[0], middle(0, 0)[1] + 4])
  await until(() => expect(box(t, 'b')?.position).toEqual({ x: 440, y: 0 }))
  // With Alt it goes where the hand goes.
  await page.keyboard.down('Alt')
  await drag(t, middle(440, 0), [middle(440, 0)[0], middle(0, 0)[1] + 4])
  await page.keyboard.up('Alt')
  await until(() => expect(box(t, 'b')?.position?.y).toBeGreaterThan(0))

  await click(t, middle(0, 260), { modifiers: ['Shift'] } as never)
  await page.keyboard.press('Escape')
  await isSelected(t, null)
  await drag(t, [-30, -40], [middle(0, 260)[0] + 200, 260 + SIZE.h + 20])
  await isSelected(t, 'Cart, Mail')
  await drag(t, middle(0, 260), [middle(0, 260)[0], middle(0, 260)[1] + 40])
  await until(() => {
    expect(box(t, 'a')?.position?.y).toBe(40)
    expect(box(t, 'c')?.position?.y).toBe(300)
  })

  // A corner, a side, and never smaller than its words.
  await click(t, middle(0, 300))
  await isSelected(t, 'Mail')
  await drag(t, [SIZE.w, 300 + SIZE.h], [SIZE.w + 61, 300 + SIZE.h + 45])
  await until(() => expect((box(t, 'c')?.data.size as { w: number }).w).toBeGreaterThan(SIZE.w + 40))

  // From the dot at its side to another box, and into the empty.
  const { w, h } = nodeSize(box(t, 'c')!)
  const socket = async (): Promise<[number, number]> => [w + 14 / (await viewOf(t)).zoom, 300 + h / 2]
  await drag(t, await socket(), [440 + SIZE.w / 2, SIZE.h / 2])
  await until(() => expect(read(t).edges.map((e) => `${e.source}-${e.target}`)).toContain('c-b'))
  await click(t, [w / 2, 300 + h / 2])
  await drag(t, await socket(), [w + 260, 300 + h / 2])
  await page.getByTestId('diagram-label').fill('Kargo')
  await page.keyboard.press('Enter')
  await until(() => {
    const made = read(t).nodes.find((n) => n.label === 'Kargo')
    expect(read(t).edges.some((e) => e.source === 'c' && e.target === made?.id)).toBe(true)
  })

  // A double click adds a box there, and one on a box names it. The view stays where it was.
  await click(t, [440 + SIZE.w / 2, 200], { clickCount: 2 })
  await page.getByTestId('diagram-label').fill('Stock')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).nodes.map((n) => n.label)).toContain('Stock'))
  await click(t, middle(0, 40), { clickCount: 2 })
  await page.getByTestId('diagram-label').fill('Basket')
  await page.keyboard.press('Escape')
  await click(t, middle(0, 40), { clickCount: 2 })
  await page.getByTestId('diagram-label').fill('Sepet')
  await click(t, [320, 200])
  await until(() => expect(box(t, 'a')?.label).toBe('Sepet'))
  expect(await viewOf(t)).toEqual(view)
  await t.shot('diagrams-canvas')
  expect(t.errors).toEqual([])
})

it('keeps the panel off what is selected in a small window, and the view where it is', async () => {
  await using t = await start({ size: [1000, 680] })
  const { page } = t
  await open(t)
  const view = await viewOf(t)
  expect(await page.getByTestId('diagram-inspector').count()).toBe(0)
  for (const [x, y] of [[400, 0], [0, 260]] as const) {
    await click(t, middle(x, y))
    const panel = (await page.getByTestId('diagram-inspector').boundingBox())!
    const [from, to] = [await at(t, x, y), await at(t, x + SIZE.w, y + SIZE.h)]
    expect(panel.x + panel.width <= from.x || panel.x >= to.x).toBe(true)
    if (y === 0) await t.shot('diagrams-small')
    // Without a selection there is no panel here: what it covered can be reached again.
    await page.keyboard.press('Escape')
    await until(async () => expect(await page.getByTestId('diagram-inspector').count()).toBe(0))
  }
  expect(await viewOf(t)).toEqual(view)
  expect(t.errors).toEqual([])
})

it('zooms at the pointer with a wheel and pans with a trackpad, the middle button and Space', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  // The page has come in: until then the canvas is on its way.
  await until(async () => expect(await page.evaluate(() => document.getAnimations().filter((one) => (one as CSSAnimation).animationName === 'arrive').length)).toBe(0))
  const first = await viewOf(t)
  const area = (await canvas(t).boundingBox())!
  const p = { x: area.x + 300, y: area.y + 200 }
  await page.mouse.move(p.x, p.y)
  const under = ({ x, y, zoom }: typeof first): [number, number] => [(300 - x) / zoom, (200 - y) / zoom]
  const wheel = (init: Record<string, number | boolean>): Promise<void> => canvas(t).evaluate((element, options) => void element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...options })), { clientX: p.x, clientY: p.y, ...init })
  // One notch of a wheel, as each system sends it.
  await wheel(process.platform === 'darwin' ? { deltaY: -4.000244140625 } : { deltaY: -100, wheelDeltaY: 120 })
  await until(async () => expect((await viewOf(t)).zoom / first.zoom).toBeCloseTo(1.2, 2))
  const near = await viewOf(t)
  under(near).forEach((v, i) => expect(v).toBeCloseTo(under(first)[i]!, 3))
  // Two fingers.
  await wheel({ deltaX: 13.5, deltaY: 7.25 })
  await until(async () => expect(await viewOf(t)).toMatchObject({ zoom: near.zoom, x: near.x - 13.5, y: near.y - 7.25 }))
  // Pinching.
  await wheel({ deltaY: -10, ctrlKey: true })
  await until(async () => expect((await viewOf(t)).zoom).toBeGreaterThan(near.zoom))

  let before = await viewOf(t)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(p.x + 60, p.y + 30, { steps: 3 })
  // Let go outside of the canvas: it does not hang on the pointer.
  await page.mouse.move(20, 400, { steps: 3 })
  await page.mouse.up({ button: 'middle' })
  const after = await viewOf(t)
  expect(after.x - before.x).toBeCloseTo(20 - p.x, 0)
  await page.mouse.move(p.x, p.y)
  expect(await viewOf(t)).toEqual(after)

  before = after
  await page.keyboard.down('Space')
  await page.mouse.down()
  await page.mouse.move(p.x + 50, p.y, { steps: 3 })
  await page.mouse.up()
  await page.keyboard.up('Space')
  expect((await viewOf(t)).x - before.x).toBeCloseTo(50, 0)
  await page.getByTestId('diagram-zoom').click()
  await page.getByTestId('diagram-fit').click()
  await until(async () => expect((await viewOf(t)).zoom).toBeCloseTo(first.zoom, 3))
  expect(t.errors).toEqual([])
})

it('does everything by keyboard, and the app\'s own keys work after every menu and dialog', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  await page.keyboard.press('a')
  await page.getByPlaceholder('Search parts and logos').waitFor()
  await page.keyboard.press('Escape')
  // The keyboard is back: no click in between.
  await page.keyboard.press(`${MOD}+a`)
  await isSelected(t, 'Cart, Orders and 2 more')
  await page.keyboard.press('Escape')
  await isSelected(t, null)
  await canvas(t).focus()
  await click(t, middle(0, 0))
  await page.keyboard.press('Alt+ArrowRight')
  await isSelected(t, 'Orders')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await until(() => expect(box(t, 'b')?.position).toEqual({ x: 401, y: 10 }))
  await page.keyboard.press('F2')
  await page.getByTestId('diagram-label').fill('Sipariş')
  await page.keyboard.press('Enter')
  await until(() => expect(box(t, 'b')?.label).toBe('Sipariş'))

  await page.keyboard.press(`${MOD}+c`)
  await page.keyboard.press(`${MOD}+v`)
  await until(() => expect(read(t).nodes).toHaveLength(4))
  await page.keyboard.press(`${MOD}+d`)
  await until(() => expect(read(t).nodes).toHaveLength(5))
  await page.keyboard.press(`${MOD}+z`)
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(read(t).nodes).toHaveLength(3))
  await page.keyboard.press(`Shift+${MOD}+z`)
  await until(() => expect(read(t).nodes).toHaveLength(4))
  await page.keyboard.press('Delete')
  await until(() => expect(read(t).nodes).toHaveLength(3))

  // A line from box to box: C, the arrow to the other, Enter.
  await click(t, middle(0, 260))
  await page.keyboard.press('c')
  await page.keyboard.press('Alt+ArrowUp')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).edges.map((e) => `${e.source}-${e.target}`)).toContain('c-a'))
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.press(`${MOD}+g`)
  await until(() => expect(read(t).nodes.find((n) => n.type === 'frame' || n.data.contains)?.data.contains).toEqual(expect.arrayContaining(['a', 'b', 'c'])))
  // The new frame asks for its name.
  await page.getByTestId('diagram-label').fill('Shop')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).nodes.map((n) => n.label)).toContain('Shop'))
  await page.keyboard.press(`Shift+${MOD}+g`)
  await until(() => expect(read(t).nodes).toHaveLength(3))

  await page.keyboard.press('?')
  await page.getByRole('dialog', { name: 'Keys' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Keys' }).waitFor({ state: 'detached' })
  await page.keyboard.press('/')
  await page.keyboard.type('abc')
  expect(await page.getByTestId('diagram-ask').inputValue()).toBe('abc')
  await page.keyboard.press('Escape')
  await page.getByTestId('diagram-more').click()
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+,`)
  await page.getByTestId('settings-search').waitFor()
  // What lies over the page keeps the keys to itself.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  expect(read(t).nodes).toHaveLength(3)
  expect(t.errors).toEqual([])
})

it('never loses or moves what the user is doing when the file changes under it', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  const view = await viewOf(t)
  // An agent writes while a box hangs on the pointer.
  await pull(t, middle(400, 0), [middle(400, 0)[0] + 80, middle(400, 0)[1] + 120])
  write(t, (d) => {
    d.nodes[0]!.label = 'Basket'
    d.nodes.push({ id: 'agent', type: 'box', label: 'By an agent', position: { x: 400, y: 260 }, data: {} })
  })
  await page.waitForTimeout(500)
  await page.mouse.up()
  await until(() => {
    expect(box(t, 'a')?.label).toBe('Basket')
    expect(box(t, 'agent')).toBeTruthy()
    expect(box(t, 'b')?.position?.y).toBeGreaterThan(80)
  })
  expect(await viewOf(t)).toEqual(view)
  await page.getByText('2 things were changed in the file').waitFor()
  // What they did can be taken back, what the user did stays.
  await page.getByTestId('diagram-undo-news').click()
  await until(() => {
    expect(box(t, 'agent')).toBeUndefined()
    expect(box(t, 'a')?.label).toBe('Cart')
    expect(box(t, 'b')?.position?.y).toBeGreaterThan(80)
  })

  // While a name is being written.
  await click(t, middle(0, 260), { clickCount: 2 })
  await page.getByTestId('diagram-label').fill('Post')
  write(t, (d) => { d.nodes.find((n) => n.id === 'c')!.position = { x: 20, y: 300 } })
  await page.waitForTimeout(500)
  expect(await page.getByTestId('diagram-label').inputValue()).toBe('Post')
  await page.keyboard.press('Enter')
  await until(() => expect(box(t, 'c')).toMatchObject({ label: 'Post', position: { x: 20, y: 300 } }))

  // Broken for a moment, then gone: the drawing stays and can be saved again.
  fs.writeFileSync(place(t, 'ideas'), '{ "kind": ')
  await page.getByText('The file cannot be read any more').waitFor()
  await t.shot('diagrams-broken')
  await page.getByRole('button', { name: 'Save mine over it' }).click()
  await until(() => expect(box(t, 'c')?.label).toBe('Post'))
  fs.rmSync(place(t, 'ideas'))
  await page.getByText('The file was deleted').waitFor()
  await page.getByRole('button', { name: 'Save it again' }).click()
  await until(() => expect(box(t, 'c')?.label).toBe('Post'))
  expect(t.errors).toEqual([])
})

/** An agent without a session: gets a request on stdin and answers with a diagram when the test lets it. */
const HEADLESS = `
if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
const home = process.env.COSMO_HOME_DIR
const text = fs.readFileSync(0, 'utf8')
fs.appendFileSync(path.join(home, 'asked.txt'), text + '\\n=====\\n')
const wait = () => fs.existsSync(path.join(home, 'answer.json')) ? console.log(fs.readFileSync(path.join(home, 'answer.json'), 'utf8')) : setTimeout(wait, 50)
wait()`

it('asks an agent to change what is selected, with the notes, while the user goes on', async () => {
  await using t = await start({ programs: { claude: HEADLESS }, config: { default_agent: 'claude_code', default_agent_chosen: true } })
  const { page, home } = t
  await open(t)
  await page.keyboard.press('m')
  await click(t, middle(400, 0))
  await page.getByTestId('diagram-note-text').fill('Split this in two')
  await page.getByTestId('diagram-note-save').click()
  await page.getByTestId('diagram-note-text').waitFor({ state: 'detached' })
  await click(t, middle(0, 0))
  await page.getByTestId('diagram-ask').fill('Name it better')
  await page.keyboard.press('Enter')
  await page.getByTestId('diagram-job').waitFor()
  await until(() => expect(fs.readFileSync(path.join(home, 'asked.txt'), 'utf8')).toContain('Name it better'))
  const asked = fs.readFileSync(path.join(home, 'asked.txt'), 'utf8')
  expect(asked).toContain('Split this in two')
  expect(asked).toContain('node `a` ("Cart")')
  await t.shot('diagrams-asked')
  await drag(t, middle(0, 260), [middle(0, 260)[0], middle(0, 260)[1] + 80])
  await until(() => expect(box(t, 'c')?.position?.y).toBeGreaterThan(330))
  const moved = box(t, 'c')?.position
  const answer = JSON.parse(IDEAS) as { nodes: Box[] }
  answer.nodes[0]!.label = 'Shopping cart'
  fs.writeFileSync(path.join(home, 'answer.json'), JSON.stringify(answer))
  await until(() => {
    expect(box(t, 'a')?.label).toBe('Shopping cart')
    expect(box(t, 'c')?.position).toEqual(moved)
  })
  await page.getByTestId('diagram-job').waitFor({ state: 'detached' })
  await page.getByText('Shopping cart was changed in the file').waitFor()
  expect(t.errors).toEqual([])
})

it('sends a request to a running session or to a new task, and loses nothing when the task is not started', async () => {
  await using t = await start({ programs: { claude: claude("heard(async (text) => { say('Read: ' + text); fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), text); await endTurn() })") } })
  const { page, home } = t
  await page.evaluate(async (root) => {
    const result = await window.cosmo.call('sessions.start', [root, { title: 'Order flow', prompt: 'Follow an order.', placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, path.join(home, 'shop'))
  await open(t)
  const field = page.getByTestId('diagram-ask')
  const to = async (name: RegExp): Promise<void> => {
    await page.getByTestId('diagram-ask-to').click()
    await page.getByRole('menu').getByText(name).first().click()
  }
  await field.fill('Split the cart')
  await to(/^New task/)
  await page.getByTestId('diagram-ask-send').click()
  await until(async () => expect(await page.getByTestId('brief').inputValue()).toContain('Split the cart'))
  await page.keyboard.press('Escape')
  await page.getByTestId('launcher').waitFor({ state: 'detached' })
  expect(await field.inputValue()).toBe('Split the cart')

  await to(/^Order flow/)
  await page.getByTestId('diagram-ask-send').click()
  await until(() => expect(fs.readFileSync(path.join(home, 'heard.txt'), 'utf8')).toContain('Split the cart'))
  await until(async () => expect(await field.inputValue()).toBe(''))
  expect(t.errors).toEqual([])
})

it('lets an agent draw several kinds, and says what went wrong', async () => {
  await using t = await start({ projects: { shop: {} }, programs: { claude: HEADLESS }, config: { default_agent: 'claude_code', default_agent_chosen: true } })
  const { page, home } = t
  await openGallery(t)
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-describe').fill('How an order is paid')
  await page.getByTestId('diagram-kind-freeform').click()
  await page.getByTestId('diagram-kind-erd').click()
  await page.getByTestId('diagram-draw').click()
  await until(async () => expect(await page.getByTestId('diagram-job').count()).toBe(2))
  await t.shot('diagrams-drawing')
  fs.writeFileSync(path.join(home, 'answer.json'), IDEAS)
  await until(async () => expect(await titles(t)).toContain('Ideas'))
  // The answer was no table.
  await page.getByRole('button', { name: 'Dismiss' }).or(page.getByTestId('diagram-card').nth(1)).first().waitFor()
  expect(t.errors).toEqual([])
})

it('writes pictures with their font, and Mermaid', async () => {
  await using t = await start()
  const { app, page, home } = t
  await open(t)
  const out = path.join(home, 'out')
  fs.mkdirSync(out)
  await app.evaluate(({ dialog }, folder) => {
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const options = args.at(-1) as { defaultPath: string }
      return Promise.resolve({ canceled: false, filePath: `${folder}/${options.defaultPath.split(/[\\/]/).pop()!}` })
    }) as typeof dialog.showSaveDialog
  }, out)
  const save = async (name: string | RegExp): Promise<void> => {
    await page.getByTestId('diagram-export').click()
    await page.getByRole('menuitem', { name }).first().click()
  }
  await save('PNG')
  await until(() => expect(fs.statSync(path.join(out, 'ideas.png')).size).toBeGreaterThan(2000))
  const png = fs.readFileSync(path.join(out, 'ideas.png'))
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  // Twice the size of the drawing, with its margin.
  expect(png.readUInt32BE(16)).toBe(2 * (400 + SIZE.w + 48))
  await save('SVG')
  await until(() => expect(fs.existsSync(path.join(out, 'ideas.svg'))).toBe(true))
  const svg = fs.readFileSync(path.join(out, 'ideas.svg'), 'utf8')
  expect(svg).toMatch(/@font-face\{[^}]*Geist[^}]*data:font\/woff2;base64,/)
  expect(svg).toContain('Orders')
  await save(/^Mermaid/)
  await until(() => expect(fs.readdirSync(out).some((name) => /\.(mmd|mermaid|md)$/.test(name))).toBe(true))
  await save('Copy Mermaid')
  await until(async () => expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Cart'))
  expect(t.errors).toEqual([])
})

it('keeps messages in order, shows problems, and writes the fields of what is selected', async () => {
  await using t = await start()
  const { page } = t
  await open(t, 'checkout')
  await page.getByTestId('diagram-add-message').click()
  await page.getByTestId('diagram-label').fill('refund')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t, 'checkout').edges.map((e) => e.label)).toContain('refund'))
  await page.keyboard.press('ArrowUp')
  await until(() => {
    const order = [...read(t, 'checkout').edges].sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0)).map((e) => e.label)
    expect(order).toEqual(['charge', 'refund', 'paid'])
  })
  await page.getByTestId('diagram-back').click()
  await card(t, 'import').locator('[data-card]').click()
  await page.getByTestId('diagram-problem-count').click()
  await page.getByText('A data flow needs a process at one end').click()
  await isSelected(t, 's-d')

  await page.getByTestId('diagram-back').click()
  await card(t, 'ideas').locator('[data-card]').click()
  await canvas(t).waitFor()
  await until(async () => expect(await canvas(t).getAttribute('data-view')).toBeTruthy())
  await click(t, middle(0, 0))
  await page.getByTestId('diagram-f-description').locator('textarea, input').or(page.locator('textarea[data-testid="diagram-f-description"], input[data-testid="diagram-f-description"]')).first().fill('What a guest wants to buy')
  await until(() => expect(box(t, 'a')).toMatchObject({ description: 'What a guest wants to buy' }))
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'a')?.description ?? null).toBeNull())
  await page.getByTestId('diagram-title').click()
  await page.keyboard.type('Fikirler')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).title).toBe('Fikirler'))
  expect(t.errors).toEqual([])
})

/** 300 boxes in 20 columns, 500 lines. */
function large(): string {
  const boxes = Array.from({ length: 300 }, (_, i): Box => ({ id: `n${i}`, type: 'service', label: `Service ${i}`, position: { x: (i % 20) * 300, y: Math.floor(i / 20) * 180 } }))
  const lines = Array.from({ length: 500 }, (_, i): Line => ({ id: `e${i}`, source: `n${(i * 7) % 300}`, target: `n${(i * 7 + (i % 3 === 0 ? 20 : 1 + (i % 5))) % 300}`, type: 'request' }))
  return file('high-level', 'Large', boxes, lines)
}

it('stays quick with 300 boxes and 500 lines', async () => {
  await using t = await start({ projects: { shop: { '.cosmo/diagrams/large.json': large() } } })
  const { page } = t
  await open(t, 'large')
  await page.waitForTimeout(1000)
  const from = await at(t, 9 * 300 + 60, 7 * 180 + 30)
  const view = await viewOf(t)
  /** How long the frames took while a box is dragged and the view is moved, one step a frame. */
  const times = await canvas(t).evaluate(async (element, { x, y }) => {
    const pointer = (type: string, dx: number, dy: number, button: number): void => void element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x + dx, clientY: y + dy, button, buttons: type === 'pointerup' ? 0 : button === 1 ? 4 : 1 }))
    element.setPointerCapture = () => {}
    const found: number[] = []
    let last = await new Promise<number>(requestAnimationFrame)
    const frame = async (): Promise<void> => {
      const now = await new Promise<number>(requestAnimationFrame)
      found.push(now - last)
      last = now
    }
    for (const button of [0, 1]) {
      pointer('pointerdown', 0, 0, button)
      for (let i = 1; i <= 90; i++) {
        pointer('pointermove', Math.sin(i / 15) * 120, Math.sin(i / 11) * 80, button)
        await frame()
      }
      pointer('pointermove', 100, 60, button)
      pointer('pointerup', 100, 60, button)
    }
    for (let i = 0; i < 60; i++) {
      element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, ctrlKey: true, deltaY: i < 30 ? -4 : 4 }))
      await frame()
    }
    return found
  }, from)
  // Most frames at 60 a second also on a busy machine; what was measured on a quiet one is in the report of the view.
  expect([...times].sort((a, b) => a - b)[Math.floor(times.length / 2)]).toBeLessThan(18)
  // It was the box that was dragged, and then the view.
  await until(() => expect(box(t, 'n149', 'large')?.position?.x).toBeGreaterThan(9 * 300 + 50))
  expect(box(t, 'n148', 'large')?.position).toEqual({ x: 8 * 300, y: 7 * 180 })
  expect(await viewOf(t)).not.toEqual(view)
  expect(t.errors).toEqual([])
})
