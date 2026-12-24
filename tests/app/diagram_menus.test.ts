import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { build } from '../../src/core/diagrams/scene'
import { at, box, canvas, card, click, drag, file, isSelected, middle, open, openGallery, place, pull, read, SIZE, start, until, viewOf } from './diagram_kit'
import { MOD, type TestApp } from './harness'

// What the menus, the panel and the lists of a diagram do: each thing once, as a person reaches it.

/** An item of the menu that is open; behind some stands their key. */
const item = (t: TestApp, name: string) => t.page.getByRole('menuitem').filter({ hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}([⌘⇧⌫↩C].*|Ctrl.*|Shift.*|Enter|Del)?$`) })
const menu = async (t: TestApp, name: string, sub?: string): Promise<void> => {
  await item(t, name).first().click()
  if (sub) await item(t, sub).click()
}
const field = (t: TestApp, name: string) => t.page.getByTestId(`diagram-f-${name}`)
/** Picks from a list of the panel. */
const choose = async (t: TestApp, list: string, value: string): Promise<void> => {
  await t.page.getByTestId('diagram-inspector').getByRole('button', { name: list, exact: true }).click()
  await t.page.getByRole('menuitemradio', { name: value, exact: true }).click()
}

it('does everything with the right button that the menu offers', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  // On the empty canvas: it adds just there.
  await click(t, [440, 260], { button: 'right' })
  await t.shot('diagram-menu-empty')
  await menu(t, 'Add', 'Box')
  await page.getByTestId('diagram-label').fill('Stock')
  await page.keyboard.press('Enter')
  await until(() => {
    const made = read(t).nodes.find((n) => n.label === 'Stock')!
    expect(Math.abs(made.position!.x + SIZE.w / 2 - 440)).toBeLessThan(12)
    expect(Math.abs(made.position!.y + SIZE.h / 2 - 260)).toBeLessThan(12)
  })
  await click(t, [200, 180], { button: 'right' })
  await menu(t, 'Select all')
  await isSelected(t, 'Cart, Orders and 3 more')
  await click(t, [200, 180], { button: 'right' })
  await menu(t, 'Fit to view')

  // On a box: it is selected first, and everything is about it.
  await click(t, middle(0, 0), { button: 'right' })
  await isSelected(t, 'Cart')
  await t.shot('diagram-menu-box')
  await menu(t, 'Rename')
  await page.getByTestId('diagram-label').fill('Basket')
  await page.keyboard.press('Enter')
  await until(() => expect(box(t, 'a')?.label).toBe('Basket'))
  await click(t, middle(0, 0), { button: 'right' })
  await menu(t, 'Duplicate')
  await until(() => expect(read(t).nodes.filter((n) => n.label === 'Basket')).toHaveLength(2))
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(read(t).nodes).toHaveLength(4))
  await click(t, middle(0, 260), { button: 'right' })
  await menu(t, 'Cut')
  await until(() => expect(box(t, 'c')).toBeUndefined())
  // Pasted where the menu was opened.
  await click(t, [120, 420], { button: 'right' })
  await menu(t, 'Paste')
  await until(() => {
    const mail = read(t).nodes.find((n) => n.label === 'Mail')!
    expect(Math.abs(mail.position!.x + SIZE.w / 2 - 120)).toBeLessThan(12)
    expect(Math.abs(mail.position!.y + SIZE.h / 2 - 420)).toBeLessThan(12)
  })
  // A line from here to the box that is clicked next.
  await click(t, middle(0, 0), { button: 'right' })
  await menu(t, 'Connect from here')
  await page.mouse.move(...(Object.values(await at(t, 300, 300)) as [number, number]))
  await click(t, [120, 420])
  await until(() => {
    const mail = read(t).nodes.find((n) => n.label === 'Mail')!
    expect(read(t).edges.map((e) => `${e.source}-${e.target}`)).toContain(`a-${mail.id}`)
  })
  await page.keyboard.press('Escape')
  await click(t, middle(0, 0), { button: 'right' })
  await menu(t, 'Add note')
  await page.getByRole('dialog').getByRole('textbox').fill('Name it as the shop does')
  await page.getByRole('dialog').getByRole('button', { name: 'Add note' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })

  await click(t, middle(400, 0), { button: 'right' })
  await menu(t, 'Put in a frame')
  await page.getByTestId('diagram-label').fill('Backend')
  await page.keyboard.press('Enter')
  await until(() => expect(read(t).nodes.find((n) => n.label === 'Backend')?.data.contains).toEqual(['b']))
  const frame = read(t).nodes.find((n) => n.label === 'Backend')!
  await click(t, [frame.position!.x + 60, frame.position!.y + 10], { button: 'right' })
  await menu(t, 'Remove the frame')
  await until(() => expect(read(t).nodes.map((n) => n.label)).not.toContain('Backend'))
  await click(t, middle(400, 0), { button: 'right' })
  await menu(t, 'Delete')
  await until(() => expect(box(t, 'b')).toBeUndefined())
  // One that has something else selected keeps nothing of it.
  await click(t, middle(0, 0), { button: 'right' })
  await isSelected(t, 'Basket')
  await menu(t, 'Build it with an agent')
  await page.getByText(/Build .*Basket.* in this project/).first().waitFor()
  expect(t.errors).toEqual([])
})

it('puts what is dragged from the list where it is let go, and imported cloud icons with it', async () => {
  await using t = await start({ prepare: (home) => {
    fs.mkdirSync(path.join(home, 'icons/Arch_Compute'), { recursive: true })
    for (const name of ['AWS-Lambda', 'Amazon-EC2']) fs.writeFileSync(path.join(home, `icons/Arch_Compute/Arch_${name}_48.svg`), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#e57300"/></svg>')
  } })
  const { page } = t
  // The system's dialog for files is answered for the user.
  await t.app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as never), path.join(t.home, 'icons'))
  await open(t)
  const { x, y } = await at(t, 440, 300)
  await page.getByTestId('diagram-add').click()
  const part = (await page.getByTestId('diagram-part-box').boundingBox())!
  await page.mouse.move(part.x + 20, part.y + 20)
  await page.mouse.down()
  await page.mouse.move(x - 50, y - 10)
  await page.mouse.move(x, y)
  await t.shot('diagram-part-dragged')
  await page.mouse.up()
  await until(() => expect(read(t).nodes).toHaveLength(4))
  const made = read(t).nodes.at(-1)!
  expect(Math.hypot(made.position!.x + SIZE.w / 2 - 440, made.position!.y + SIZE.h / 2 - 300)).toBeLessThan(15)

  await page.getByTestId('diagram-more').click()
  await menu(t, 'Import cloud icons', 'From a folder…')
  // The files do not say whose they are.
  const who = page.getByRole('dialog', { name: 'Whose icons are these?' })
  const told = page.getByText(/icons? (was|were )?imported/)
  await who.or(told).first().waitFor()
  if (await who.isVisible()) await who.getByRole('button', { name: 'AWS' }).click()
  await told.first().waitFor()
  await canvas(t).focus()
  await page.keyboard.press('a')
  await page.getByPlaceholder('Search parts and logos').fill('lambda')
  await page.getByRole('heading', { name: 'Cloud icons' }).waitFor()
  await t.shot('diagram-cloud-icons')
  await page.getByTestId(/^diagram-part-icon/).first().click()
  await until(() => expect(read(t).nodes.at(-1)!.data.provider).toBe('aws'))
  // It is drawn, and in the picture that is written.
  await page.waitForTimeout(400)
  await t.shot('diagram-cloud-icon-drawn')
  await page.getByTestId('diagram-export').click()
  const saved = path.join(t.home, 'ideas.svg')
  await t.app.evaluate(({ dialog }, filePath) => void (dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never), saved)
  await menu(t, 'SVG picture')
  await until(() => expect(fs.readFileSync(saved, 'utf8')).toContain('data:image/svg+xml'))
  expect(t.errors).toEqual([])
})

it('changes the text of a diagram, copies it, lays it out and deletes it from its own menu', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  const more = async (name: string): Promise<void> => {
    await page.getByTestId('diagram-more').click()
    await menu(t, name)
  }
  await more('Edit source (JSON)')
  const source = page.getByTestId('diagram-source')
  const text = await source.inputValue()
  expect(JSON.parse(text)).toMatchObject({ kind: 'freeform', title: 'Ideas' })
  await source.fill('{ "kind": ')
  await page.getByTestId('diagram-source-apply').click()
  await page.getByRole('dialog').getByRole('alert').waitFor()
  await t.shot('diagram-source')
  await source.fill(text.replace('"Cart"', '"Sepet"'))
  await page.getByTestId('diagram-source-apply').click()
  await until(() => expect(box(t, 'a')?.label).toBe('Sepet'))
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'a')?.label).toBe('Cart'))

  await more('Auto layout')
  await until(() => expect(read(t).nodes.map((n) => n.position)).not.toEqual([{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 0, y: 260 }]))
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'b')?.position).toEqual({ x: 400, y: 0 }))
  await page.keyboard.press(process.platform === 'darwin' ? `Shift+${MOD}+z` : `${MOD}+y`)
  await until(() => expect(box(t, 'b')?.position).not.toEqual({ x: 400, y: 0 }))

  await more('Duplicate')
  await until(async () => expect(await page.getByTestId('diagram-title').innerText()).toBe('Ideas (copy)'))
  await more('Delete diagram')
  await page.getByTestId('diagram-gallery').waitFor()
  await until(() => expect(fs.readdirSync(path.join(t.home, 'shop/.cosmo/diagrams')).filter((name) => name.endsWith('.json')).sort()).toEqual(['broken.json', 'checkout.json', 'ideas.json', 'import.json']))
  // One that cannot be read says so, and leads to its file.
  await card(t, 'broken').locator('[data-card]').click()
  await page.getByText('The file could not be read').waitFor()
  await t.app.evaluate(({ shell }) => {
    const shown: string[] = []
    Object.assign(globalThis, { shown })
    shell.showItemInFolder = (file) => void shown.push(file)
  })
  await page.getByRole('button', { name: 'Show in folder' }).click()
  await until(async () => expect(await t.app.evaluate(() => (globalThis as never as { shown: string[] }).shown)).toEqual([place(t, 'broken')]))
  expect(t.errors.filter((error) => !error.includes('broken'))).toEqual([])
})

it('writes everything the panel offers: types, logos, frames, lines, and what several have together', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  await click(t, middle(0, 0))
  await page.getByTestId('diagram-logo').click()
  await page.getByPlaceholder('Search logos').fill('postg')
  await t.shot('diagram-logos')
  await page.keyboard.press('Enter')
  await until(() => expect(box(t, 'a')?.data.tech).toBe('PostgreSQL'))
  await page.getByTestId('diagram-logo').click()
  await page.getByRole('button', { name: 'No logo' }).last().click()
  await until(() => expect(box(t, 'a')?.data.tech).toBeUndefined())
  await choose(t, 'Type', 'Zone')
  await until(() => expect(box(t, 'a')?.type).toBe('zone'))
  await click(t, middle(400, 0))
  await choose(t, 'Inside', 'Cart')
  await until(() => expect(box(t, 'a')?.data.contains).toEqual(['b']))
  await choose(t, 'Inside', 'Nothing')
  await until(() => expect(box(t, 'a')?.data.contains ?? []).toEqual([]))
  await page.keyboard.press('Escape')
  await canvas(t).focus()
  for (let n = 0; n < 6; n++) await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'a')?.type).toBe('box'))

  // Its line: the other way round, and to the box at its end.
  const line = await at(t, 400 - 30, SIZE.h / 2)
  await page.mouse.click(line.x, line.y)
  await isSelected(t, 'places')
  await page.getByTestId('diagram-reverse').click()
  await until(() => expect(read(t).edges.map((e) => `${e.source}-${e.target}`)).toEqual(['b-a']))
  await field(t, 'e_label').fill('belongs to')
  await until(() => expect(read(t).edges[0]!.label).toBe('belongs to'))
  // Its end, pulled to another box.
  await drag(t, [400, SIZE.h / 2], middle(0, 260))
  await until(() => expect(read(t).edges.map((e) => `${e.source}-${e.target}`)).toEqual(['c-a']))
  await page.getByTestId('diagram-inspector').getByRole('button', { name: 'Cart' }).click()
  await isSelected(t, 'Cart')

  // Several together.
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+a`)
  const panel = page.getByTestId('diagram-inspector')
  for (const [how, same] of [['left', 'x'], ['top', 'y']] as const) {
    await page.getByTestId(`diagram-align-${how}`).click()
    await until(() => expect(new Set(read(t).nodes.map((n) => n.position![same])).size).toBe(1))
    await canvas(t).focus()
    // Taking back selects what it moved.
    await page.keyboard.press(`${MOD}+z`)
    await until(() => expect(new Set(read(t).nodes.map((n) => n.position![same])).size).toBe(2))
    await page.keyboard.press(`${MOD}+a`)
  }
  for (const how of ['center', 'right', 'middle', 'bottom']) await page.getByTestId(`diagram-align-${how}`).click()
  await until(() => expect(new Set(read(t).nodes.map((n) => `${n.position!.x} ${n.position!.y}`)).size).toBe(1))
  await canvas(t).focus()
  for (let n = 0; n < 4; n++) await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'b')?.position).toEqual({ x: 400, y: 0 }))
  await page.keyboard.press(`${MOD}+a`)
  await panel.getByRole('button', { name: 'Same space between, side by side' }).click()
  await panel.getByRole('button', { name: 'Same space between, one below the other' }).click()
  await until(() => expect(read(t).nodes.map((n) => n.position!.x).sort((a, b) => a - b)).toEqual([0, 200, 400]))
  // The keys for the same.
  await page.keyboard.press('Alt+a')
  await until(() => expect(new Set(read(t).nodes.map((n) => n.position!.x)).size).toBe(1))
  await panel.getByRole('button', { name: 'Put in a frame' }).click()
  await page.keyboard.press('Escape')
  await until(() => expect(read(t).nodes).toHaveLength(4))
  expect(t.errors).toEqual([])
})

const PARTS = {
  '.cosmo/diagrams/all.json': file('freeform', 'All', [{ id: 'a' }]),
  '.cosmo/diagrams/classes.json': file('uml-class', 'Classes', [{ id: 'order', type: 'class', label: 'Order', position: { x: 0, y: 0 } }, { id: 'state', type: 'enum', label: 'State', position: { x: 400, y: 0 } }]),
  '.cosmo/diagrams/tables.json': file('erd', 'Tables', [{ id: 'users', type: 'entity', label: 'users', position: { x: 0, y: 0 } }]),
  '.cosmo/diagrams/screens.json': file('ux-flow', 'Screens', [{ id: 'login', type: 'screen', label: 'Login', position: { x: 0, y: 0 } }]),
  '.cosmo/diagrams/states.json': file('uml-state', 'States', [{ id: 'open', type: 'state', label: 'Open', position: { x: 0, y: 0 } }]),
  '.cosmo/diagrams/board.json': file('hw-schematic', 'Board', [{ id: 'u1', type: 'part', label: 'U1', position: { x: 0, y: 0 }, data: { part: 'mcu', pins: [{ name: 'SDA', side: 'right' }, { name: 'SCL', side: 'right' }] } }, { id: 'u2', type: 'part', label: 'U2', position: { x: 500, y: 0 }, data: { part: 'sensor', pins: [{ name: 'SDA', side: 'left' }] } }], [{ id: 'n', source: 'u1', target: 'u2', type: 'net' }]),
  '.cosmo/diagrams/model.json': file('nn-architecture', 'Net', [{ id: 'l1', type: 'layer', label: 'Dense', position: { x: 0, y: 0 } }]),
  '.cosmo/diagrams/data.json': file('dataflow', 'Data', [{ id: 'price', type: 'process', label: 'Price', position: { x: 0, y: 0 } }, { id: 'orders', type: 'datastore', label: 'Orders', position: { x: 400, y: 0 } }]),
  '.cosmo/diagrams/packages.json': file('uml-package', 'Packages', [{ id: 'cart', type: 'package', label: 'cart', position: { x: 0, y: 0 } }]),
  '.cosmo/diagrams/services.json': file('microservice', 'Services', [{ id: 'bus', type: 'broker', label: 'Bus', position: { x: 0, y: 0 } }, { id: 'pay', type: 'service', label: 'Pay', position: { x: 400, y: 0 } }]),
  '.cosmo/diagrams/chip.json': file('fpga-block', 'Chip', [{ id: 'dma', type: 'ip', label: 'DMA', position: { x: 0, y: 0 } }])
}

it('has the fields of every kind of box, and what is written there is in the file', async () => {
  await using t = await start({ projects: { shop: PARTS } })
  const { page } = t
  const write = async (name: string, id: string, texts: Record<string, string>, want: object): Promise<void> => {
    await open(t, name)
    await canvas(t).focus()
    for (let n = 0; n < 6 && !(await canvas(t).getAttribute('aria-label'))!.includes(`Selected: ${box(t, id, name)!.label}`); n++) {
      await page.keyboard.press(`${MOD}+a`)
      await page.keyboard.press('Tab')
      for (let step = 0; step < n; step++) await page.keyboard.press('Tab')
      await page.waitForTimeout(60)
    }
    const more = page.getByTestId('diagram-more-fields')
    if (await more.count()) await more.click()
    for (const [key, text] of Object.entries(texts)) await field(t, key).fill(text)
    await until(() => expect(box(t, id, name)!.data).toMatchObject(want))
    await t.shot(`diagram-fields-${name}`)
  }
  await write('classes', 'order', { stereotype: 'aggregate', attributes: '+ total: number\n- paid: boolean', methods: '+ pay(): void' }, { stereotype: 'aggregate' })
  expect(JSON.stringify(box(t, 'order', 'classes')!.data)).toMatch(/total.*paid.*pay/)
  await write('classes', 'state', { values: 'open\npaid' }, { values: ['open', 'paid'] })
  await write('tables', 'users', { columns: 'id uuid pk\nmail text' }, { columns: [{ name: 'id', type: 'uuid' }, { name: 'mail' }] })
  expect(JSON.stringify(box(t, 'users', 'tables')!.data)).toMatch(/uuid.*mail/)
  await write('screens', 'login', { route: '/login' }, { route: '/login' })
  await page.getByRole('radio', { name: 'Mobile' }).click()
  await until(() => expect(box(t, 'login', 'screens')!.data.platform).toBe('mobile'))
  await write('states', 'open', { entry: 'mail the customer', exit: 'log' }, { entry: 'mail the customer', exit: 'log' })
  await write('board', 'u1', { part_number: 'RP2040', voltage: '3.3 V' }, { voltage: '3.3 V' })
  await write('model', 'l1', { out_shape: '[128]', param_count: '1.2M', repeat: '3' }, { paramCount: 1_200_000, repeat: 3 })
  await write('data', 'price', { number: '1.1', technology: 'Node' }, { number: '1.1', technology: 'Node' })
  await write('data', 'orders', { number: 'D7', description: 'Every order' }, { number: 'D7' })
  expect(box(t, 'orders', 'data')!.description).toBe('Every order')
  await write('packages', 'cart', { stereotype: 'subsystem', elements: 'total\nitems' }, { stereotype: 'subsystem', elements: ['total', 'items'] })
  await write('services', 'bus', { technology: 'Kafka', elements: 'orders.placed\norders.paid' }, { technology: 'Kafka', elements: ['orders.placed', 'orders.paid'] })
  await write('services', 'pay', { provider: 'aws', service: 'lambda', security: 'mTLS' }, { provider: 'aws', service: 'lambda', security: ['mTLS'] })
  // `?` says that a fact is not known, which is something else than to say nothing.
  await write('chip', 'dma', { vendor_ip: '?', clock_domain: 'sys', ports: 'clk in 1\ndata out 32 AXI4-Stream clk=sys', params: 'WIDTH=32' }, { vendorIp: null, clockDomain: 'sys', ports: [{ name: 'clk', width: 1 }, { name: 'data', dir: 'out', width: 32, clock: 'sys' }] })
  expect(JSON.stringify(box(t, 'dma', 'chip')!.data.params)).toMatch(/WIDTH.*32/)

  // What is said of a whole model.
  await open(t, 'model')
  await canvas(t).focus()
  await page.keyboard.press('Escape')
  await field(t, 'm_task').fill('Digits')
  await field(t, 'm_total').fill('12.5M')
  await field(t, 'm_trainable').fill('?')
  await until(() => expect(read(t, 'model').model).toMatchObject({ task: 'Digits', totalParams: 12_500_000, trainableParams: null }))
  await t.shot('diagram-fields-of-model')
  expect(t.errors).toEqual([])
})

it('moves participants and messages of a sequence, by hand and with the buttons', async () => {
  await using t = await start()
  const { page } = t
  await open(t, 'checkout')
  const order = (): string[] => read(t, 'checkout').edges.toSorted((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0)).map((e) => e.id)
  const row = (): string[] => read(t, 'checkout').nodes.map((n) => n.id)
  const scene = build(read(t, 'checkout'), { t: (key) => key })
  const head = (id: string): [number, number] => {
    const { x, y, w, h } = scene.boxes.get(id)!.r
    return [x + w / 2, y + Math.min(h, 40) / 2]
  }
  const message = (id: string): [number, number] => {
    const { pts } = scene.routes[read(t, 'checkout').edges.findIndex((edge) => edge.id === id)]!
    return [(pts[0]!.x + pts.at(-1)!.x) / 2, pts[0]!.y]
  }
  await click(t, head('web'))
  await isSelected(t, 'Web')
  await page.getByRole('button', { name: 'Right', exact: true }).click()
  await until(() => expect(row()).toEqual(['pay', 'web']))
  await page.getByRole('button', { name: 'Left', exact: true }).click()
  await until(() => expect(row()).toEqual(['web', 'pay']))
  await click(t, message('m1'))
  await isSelected(t, 'charge')
  await page.getByRole('button', { name: 'Later' }).click()
  await until(() => expect(order()).toEqual(['m2', 'm1']))
  await page.getByRole('button', { name: 'Earlier' }).click()
  await until(() => expect(order()).toEqual(['m1', 'm2']))
  await choose(t, 'Message', 'Async')
  await until(() => expect(read(t, 'checkout').edges.find((e) => e.id === 'm1')!.data.messageType).toBe('async'))
  // By hand: a message under the other, a participant past the other.
  await pull(t, message('m1'), [message('m2')[0], message('m2')[1] + 30])
  await t.shot('diagram-sequence-dragged')
  await page.mouse.up()
  await until(() => expect(order()).toEqual(['m2', 'm1']))
  await drag(t, head('web'), [head('pay')[0] + 80, head('pay')[1]])
  await until(() => expect(row()).toEqual(['pay', 'web']))
  expect(t.errors).toEqual([])
})

it('goes through the gallery with the arrows, and takes what is pasted or dropped there', async () => {
  await using t = await start()
  const { page } = t
  await openGallery(t)
  const now = (): Promise<string | null> => page.evaluate(() => document.activeElement!.getAttribute('aria-label'))
  await page.locator('[data-card]').first().focus()
  const first = await now()
  await page.keyboard.press('ArrowDown')
  await until(async () => expect(await now()).not.toBe(first))
  await page.keyboard.press('ArrowUp')
  await until(async () => expect(await now()).toBe(first))
  await page.evaluate(() => {
    const data = new DataTransfer()
    data.setData('text', 'flowchart LR\n  A[Cart] --> B[Orders]')
    document.querySelector('[data-testid="diagram-gallery"] [data-card]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await t.shot('diagram-pasted')
  expect(await dialog.getByRole('textbox').first().inputValue()).toContain('A[Cart] --> B[Orders]')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await canvas(t).waitFor()
  await until(() => expect(fs.readdirSync(path.join(t.home, 'shop/.cosmo/diagrams')).filter((name) => name.endsWith('.json'))).toHaveLength(5))
  await page.getByTestId('diagram-back').click()
  await page.evaluate((text) => {
    const data = new DataTransfer()
    data.items.add(new File([text], 'from-a-friend.json', { type: 'application/json' }))
    document.querySelector('[data-testid="diagram-gallery"]')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  }, file('freeform', 'From a friend', [{ id: 'x' }]))
  await dialog.getByRole('button', { name: 'Create' }).click()
  await until(async () => expect(await page.getByTestId('diagram-title').innerText()).toBe('From a friend'))
  expect(t.errors).toEqual([])
})

it('zooms and moves with the keys', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  await canvas(t).focus()
  await page.keyboard.press('0')
  await until(async () => expect((await viewOf(t)).zoom).toBe(1))
  await page.keyboard.press('=')
  await until(async () => expect((await viewOf(t)).zoom).toBeCloseTo(1.2))
  await page.keyboard.press(`${MOD}+-`)
  await until(async () => expect((await viewOf(t)).zoom).toBeCloseTo(1))
  const { x, y } = await viewOf(t)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await until(async () => expect(await viewOf(t)).toMatchObject({ x: x - 60, y: y - 60 }))
  await page.keyboard.press('i')
  await until(async () => expect(await page.getByTestId('diagram-inspector').count()).toBe(0))
  await page.keyboard.press('i')
  await page.getByTestId('diagram-inspector').waitFor()
  // It stands where it is taken only once it has come in.
  await until(async () => expect(await page.getByTestId('diagram-inspector').evaluate((panel) => panel.getAnimations().length)).toBe(0))
  // The line of the panel makes it wider, and it stays so.
  const grip = (await page.getByRole('separator', { name: 'Width of the panel' }).boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200)
  await page.mouse.down()
  await page.mouse.move(grip.x - 80, grip.y + 200, { steps: 4 })
  await page.mouse.up()
  await until(() => expect(JSON.parse(fs.readFileSync(path.join(t.home, 'config/app.json'), 'utf8')).diagram_details_width).toBeGreaterThan(340))
  // A drag that is given up with Escape changes nothing.
  await pull(t, middle(0, 0), middle(100, 100))
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForTimeout(500)
  expect(box(t, 'a')?.position).toEqual({ x: 0, y: 0 })
  expect(t.errors).toEqual([])
})
