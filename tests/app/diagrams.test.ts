import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { nodeSize } from '../../src/core/diagrams/size'
import { before, keepBefore } from '../../src/core/diagrams/before'
import { Store } from '../../src/core/store'
import { claude } from './agents'
import { at, box, canvas, card, click, drag, file, FILES, isSelected, KEY, middle, open, openGallery, place, pull, read, SIZE, start, titles, undoInNote, until, viewOf, write, type Box, type Line } from './diagram_kit'
import { MOD, type TestApp } from './harness'

it('shows the diagrams by what they are, and finds, names, copies and deletes them', async () => {
  await using t = await start()
  const { page } = t
  await openGallery(t)
  await until(async () => expect((await titles(t)).length).toBe(4))
  await card(t, 'ideas').locator('canvas').waitFor()
  expect(await page.getByRole('heading', { level: 2 }).allInnerTexts()).toEqual(['Architecture', 'UML behaviour', 'Screens and drawings', 'Others'])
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

/** An agent that writes down what it hears, and answers when the test lets it. */
const AGENT = claude(`heard(async (text) => {
  const home = process.env.COSMO_HOME_DIR
  fs.appendFileSync(path.join(home, 'heard.txt'), text + '\\n=====\\n')
  while (fs.existsSync(path.join(home, 'hold'))) await wait(50)
  say('Done.')
  await endTurn()
})`)
const heard = ({ home }: TestApp): string => (fs.existsSync(path.join(home, 'heard.txt')) ? fs.readFileSync(path.join(home, 'heard.txt'), 'utf8') : '')

it('asks an agent in a new chat to change what is selected, with the notes, while the user goes on', async () => {
  await using t = await start({ programs: { claude: AGENT }, prepare: (home) => fs.writeFileSync(path.join(home, 'hold'), '') })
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
  await until(() => expect(heard(t)).toContain('Change the diagram "Ideas" (`.cosmo/diagrams/ideas.json`): Name it better\n\nNotes on it:\n- Orders (`b`): Split this in two'))
  expect(heard(t)).toContain('- node `a` ("Cart")\n- node `b` ("Orders")')
  // It went to the usual agent, in a chat with the words as its name; the page stays, and the field is free again.
  await page.getByText('Sent to Name it better').waitFor()
  await t.shot('diagrams-asked')
  await until(async () => expect(await page.getByTestId('diagram-ask').inputValue()).toBe(''))
  await drag(t, middle(0, 260), [middle(0, 260)[0], middle(0, 260)[1] + 80])
  await until(() => expect(box(t, 'c')?.position?.y).toBeGreaterThan(330))
  const moved = box(t, 'c')?.position
  write(t, (d) => { d.nodes[0]!.label = 'Shopping cart' })
  await page.getByText('Shopping cart was changed in the file').waitFor()
  expect(box(t, 'c')?.position).toEqual(moved)
  fs.rmSync(path.join(home, 'hold'))

  // The next request goes on in the same chat, which knows what it is about; the note has been sent.
  await until(async () => expect(await page.getByTestId('ask-to').innerText()).toBe('Name it better'))
  await page.getByTestId('diagram-ask').fill('And now the arrows')
  await page.keyboard.press('Enter')
  await until(() => expect(heard(t)).toContain('And now the arrows'))
  expect(heard(t).split('Split this in two')).toHaveLength(2)
  expect(await page.locator('[data-row]').count()).toBe(1)
  expect(t.errors).toEqual([])
})

it('leads from a box to its code and to an agent that builds it, and tells what an agent changed while nobody looked', async () => {
  await using t = await start({ programs: { claude: AGENT }, projects: { shop: { ...FILES, 'src/cart/add.ts': 'export const add = 1\n' } } })
  const { page, home } = t
  const store = new Store(path.join(home, 'shop'))
  // As `diagram_save` does it.
  keepBefore(store, KEY)
  write(t, (d) => {
    d.nodes[0]!.label = 'Basket'
    d.nodes[0]!.data = { code: ['src/cart/**', 'src/gone.ts'] }
  })
  await openGallery(t)
  await card(t, 'ideas').getByLabel('Changed by an agent since you last looked').waitFor()
  await t.shot('diagrams-news-card')
  await card(t, 'ideas').locator('[data-card]').click()
  await page.getByText('Basket was changed in the file').waitFor()

  await click(t, middle(0, 0))
  const code = page.getByTestId('diagram-code')
  await expect.poll(() => code.getByRole('button', { name: 'src/cart/**' }).isEnabled()).toBe(true)
  expect(await code.getByRole('button', { name: 'src/gone.ts' }).isDisabled()).toBe(true)
  await t.shot('diagrams-code')
  await page.getByTestId('diagram-build').click()
  await expect.poll(() => page.getByTestId('brief').inputValue()).toBe('Build "Basket" (`a`) in this project, as the diagram .cosmo/diagrams/ideas.json shows it. ')
  await page.getByTestId('start').click()
  // It gets what the diagram says of that box, and the file is not to be read for it.
  await until(() => expect(heard(t)).toContain('- a "Basket" [box]\n    code: src/cart/**; src/gone.ts'))
  expect(heard(t)).not.toContain('"Mail"')

  // The user has it back as it was, and is not told again.
  await page.getByTestId('diagram-undo-news').click()
  await until(() => expect(box(t, 'a')?.label).toBe('Cart'))
  await until(() => expect(before(store, KEY)).toBeNull())
  await code.getByRole('button', { name: 'src/cart/**' }).waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('finds by itself where a diagram and the code differ, and draws a missing line with one click', async () => {
  const code = { 'src/cart/add.ts': "import { send } from '../mail/send'\nexport const add = send\n", 'src/mail/send.ts': 'export const send = () => {}\n' }
  await using t = await start({ programs: { claude: AGENT }, projects: { shop: { ...FILES, ...code } } })
  const { page } = t
  write(t, (d) => {
    d.kind = 'c4-component'
    for (const node of d.nodes) node.type = 'component'
    d.edges = []
    d.nodes[0]!.data = { code: ['src/cart/**'] }
    d.nodes[1]!.data = { code: ['src/mail/**', 'src/gone.ts'] }
  })
  await openGallery(t)
  await card(t, 'ideas').locator('[data-card]').click()
  const [a, b] = read(t).nodes.map(({ label }) => label)
  await page.getByRole('button', { name: '2 differences from the code' }).click()
  const drift = page.getByTestId('diagram-drift')
  await drift.getByRole('button', { name: `${b}: src/gone.ts is not there (any more)` }).waitFor()
  await drift.getByRole('button', { name: `${a} uses ${b}, and no line joins them` }).waitFor()
  await t.shot('diagrams-drift')
  await t.shotOther('diagrams-drift')

  // A click shows where it is.
  await drift.getByRole('button', { name: `${b}: src/gone.ts is not there (any more)` }).click()
  await until(async () => expect(await canvas(t).getAttribute('aria-label')).toBe(`Ideas. Selected: ${b}`))
  await canvas(t).focus()
  await page.keyboard.press('Escape')
  await drift.getByRole('button', { name: `${a} uses ${b}, and no line joins them` }).click()
  await until(async () => expect(await canvas(t).getAttribute('aria-label')).toMatch(new RegExp(`Selected: .*${a}.*${b}|Selected: .*${b}.*${a}`)))
  await canvas(t).focus()
  await page.keyboard.press('Escape')
  if (!(await drift.isVisible())) await page.getByRole('button', { name: '2 differences from the code' }).click()

  await drift.getByRole('button', { name: 'Draw the line' }).click()
  await until(() => expect(read(t).edges.map(({ source, target }) => [source, target])).toEqual([[read(t).nodes[0]!.id, read(t).nodes[1]!.id]]))
  await page.getByRole('button', { name: '1 difference from the code' }).waitFor()
  // An agent is told what was found, so it need not look for it.
  await page.getByTestId('diagram-compare').click()
  await expect.poll(() => page.getByTestId('brief').inputValue()).toBe(`The diagram .cosmo/diagrams/ideas.json differs from the code:\n- "${b}" (\`${read(t).nodes[1]!.id}\`): src/gone.ts is not there (any more)\nCorrect the diagram, not the code, and tell me what you changed. `)
  expect(t.errors).toEqual([])
})

it('sends a request to the chat that is chosen', async () => {
  await using t = await start({ programs: { claude: AGENT } })
  const { page, home } = t
  await page.evaluate(async (root) => {
    const result = await window.cosmo.call('sessions.start', [root, { title: 'Order flow', prompt: 'Follow an order.', placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, path.join(home, 'shop'))
  await open(t)
  const field = page.getByTestId('diagram-ask')
  await field.fill('Split the cart')
  expect(await page.getByTestId('ask-to').innerText()).toBe('New chat')
  await page.getByTestId('ask-to').click()
  await t.shot('diagrams-ask-to')
  await page.getByRole('menu').getByText('Order flow').click()
  await page.getByTestId('diagram-ask-send').click()
  await until(() => expect(heard(t)).toContain('Split the cart'))
  await until(async () => expect(await field.inputValue()).toBe(''))
  expect(await page.locator('[data-row]').count()).toBe(1)
  await page.getByRole('button', { name: 'Show the chat' }).click()
  await page.getByRole('heading', { name: 'Order flow' }).or(page.getByRole('main').getByText('Order flow')).first().waitFor()
  expect(t.errors).toEqual([])
})

it('has an agent draw new ones in a chat, of the kinds that were chosen or of the one that fits', async () => {
  await using t = await start({ projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  await openGallery(t)
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-describe').fill('How an order is paid')
  await page.getByTestId('diagram-kind-uml-sequence').click()
  await page.getByTestId('diagram-kind-erd').click()
  await t.shot('diagrams-new')
  await page.getByTestId('diagram-draw').click()
  await until(() => expect(heard(t)).toMatch(/^Draw these diagrams for Cosmo: .*\(`uml-sequence`\).*\(`erd`\)\. Subject: How an order is paid/))
  // The chat shows, and what the agent draws comes by itself.
  await page.getByText('Done.').waitFor()
  await openGallery(t)
  fs.mkdirSync(path.join(t.home, 'shop/.cosmo/diagrams'), { recursive: true })
  fs.writeFileSync(place(t, 'tables'), file('erd', 'Tables', [{ id: 'users', type: 'entity' }]))
  await until(async () => expect(await titles(t)).toEqual(['Tables']))
  await page.getByTestId('diagram-new').click()
  await page.getByTestId('diagram-kind-erd').click()
  await page.getByTestId('diagram-kind-uml-sequence').click()
  await page.getByTestId('diagram-describe').fill('The way of a parcel')
  await page.getByTestId('diagram-draw').click()
  await until(() => expect(heard(t)).toContain('Draw a diagram for Cosmo, of the kind that shows it best. Subject: The way of a parcel'))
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
  await until(async () => expect(await t.copied()).toContain('Cart'))

  // Only what is selected, with its logo.
  write(t, (d) => { d.nodes[0]!.data.tech = 'PostgreSQL' })
  await until(async () => expect(await canvas(t).getAttribute('aria-label')).toContain('Ideas'))
  await page.waitForTimeout(600)
  await click(t, middle(0, 0))
  const saveSelected = async (name: string | RegExp): Promise<void> => {
    await page.getByTestId('diagram-export').click()
    await page.getByRole('menuitem', { name: 'Selection' }).click()
    await page.getByRole('menuitem', { name }).nth(1).click()
  }
  fs.rmSync(path.join(out, 'ideas.svg'))
  await saveSelected('SVG')
  await until(() => expect(fs.existsSync(path.join(out, 'ideas.svg'))).toBe(true))
  const part = fs.readFileSync(path.join(out, 'ideas.svg'), 'utf8')
  expect(part).toContain('Cart')
  // The others are not in the file either, nor half a line to one of them.
  for (const other of ['Orders', 'Mail', 'places']) expect(part).not.toContain(other)
  // The logo is a picture in the picture.
  expect(part).toMatch(/<image|viewBox="0 0 24 24"/)
  fs.rmSync(path.join(out, 'ideas.png'))
  await saveSelected('PNG')
  await until(() => expect(fs.readFileSync(path.join(out, 'ideas.png')).readUInt32BE(16)).toBeLessThan(2 * (400 + SIZE.w)))
  await saveSelected('Copy Mermaid')
  await until(async () => expect(await t.copied()).not.toContain('Orders'))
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
