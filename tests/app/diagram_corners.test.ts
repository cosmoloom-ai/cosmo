import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { at, box, canvas, card, click, drag, file, FILES, isSelected, middle, open, openGallery, pull, read, SIZE, start, until, viewOf } from './diagram_kit'
import { MOD } from './harness'

const YARD = file('microservice', 'Yard', [
  { id: 'z', type: 'zone', label: 'Inside', position: { x: 0, y: 0 }, data: { contains: ['a', 'b'], size: { w: 640, h: 320 } } },
  { id: 'a', type: 'service', label: 'Shop', position: { x: 60, y: 80 } }, { id: 'b', type: 'service', label: 'Stock', position: { x: 340, y: 80 } }
])
/** One box lies over another: Cosmo finds better places. */
const LOOSE = file('freeform', 'Loose', [{ id: 'x', label: 'One', position: { x: 0, y: 0 } }, { id: 'y', label: 'Two', position: { x: 40, y: 30 } }, { id: 'z', label: 'Three', position: { x: 60, y: 60 } }], [{ id: 'x-y', source: 'x', target: 'y' }])
/** A frame that does not reach around what is in it. */
const TIGHT = file('microservice', 'Tight', [
  { id: 'z', type: 'zone', label: 'Inside', position: { x: 0, y: 0 }, data: { contains: ['a'], size: { w: 160, h: 90 } } }, { id: 'a', type: 'service', label: 'Shop', position: { x: 60, y: 80 } }
])

it('pulls a frame no smaller than what is in it, and goes on by itself at the edge of the canvas', async () => {
  await using t = await start({ projects: { shop: { ...FILES, '.cosmo/diagrams/yard.json': YARD } } })
  const { page } = t
  await open(t, 'yard')
  await click(t, [30, 18])
  await isSelected(t, 'Inside')
  const frame = () => box(t, 'z', 'yard')!
  await drag(t, [640, 320], [100, 60])
  await until(() => expect(frame().data.size!.w).toBeLessThan(640))
  // Both are still inside.
  const inner = box(t, 'b', 'yard')!
  expect(frame().data.size!.w).toBeGreaterThan(inner.position!.x)
  expect(frame().data.size!.h).toBeGreaterThan(inner.position!.y)
  await t.shot('diagram-frame-small')

  // A box held at the edge takes the view with it.
  await page.keyboard.press('Escape')
  const before = await viewOf(t)
  const area = (await canvas(t).boundingBox())!
  const from = await at(t, 340 + 40, 80 + 20)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 30, from.y, { steps: 3 })
  await page.mouse.move(area.x + area.width - 6, from.y, { steps: 5 })
  await until(async () => expect((await viewOf(t)).x).toBeLessThan(before.x - 200))
  await page.mouse.up()
  const rests = await viewOf(t)
  await page.waitForTimeout(200)
  expect(await viewOf(t)).toEqual(rests)
  await until(() => expect(box(t, 'b', 'yard')!.position!.x).toBeGreaterThan(900))
  expect(t.errors).toEqual([])
})

it('connects with its tool, by clicks and by a pull, and gives up beside a box', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  await canvas(t).focus()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Connect/ }).first().click()
  await click(t, middle(0, 0))
  await t.shot('diagram-connect-tool')
  await click(t, middle(0, 260))
  await until(() => expect(read(t).edges.some((e) => e.source === 'a' && e.target === 'c')).toBe(true))
  const count = read(t).edges.length
  await page.getByRole('button', { name: /Connect/ }).first().click()
  await click(t, middle(400, 0))
  await click(t, [700, 500])
  await page.getByRole('button', { name: /Connect/ }).first().click()
  await pull(t, middle(400, 0), middle(0, 260))
  await page.mouse.up()
  await until(() => expect(read(t).edges.some((e) => e.source === 'b' && e.target === 'c')).toBe(true))
  expect(read(t).edges).toHaveLength(count + 1)
  expect(t.errors).toEqual([])
})

it('keeps the places it found when it is told to, saves an old file under its new name, and takes boxes into another kind', async () => {
  await using t = await start({ projects: { shop: { ...FILES, '.cosmo/diagrams/loose.json': LOOSE, '.cosmo/diagrams/tight.json': TIGHT, '.cosmo/diagrams/old.orqen.json': FILES['.cosmo/diagrams/ideas.json'].replace('"Ideas"', '"Old ideas"') } } })
  const { page, home } = t
  const folder = path.join(home, 'shop/.cosmo/diagrams')
  await open(t, 'loose')
  await page.getByTestId('diagram-original').waitFor()
  expect(box(t, 'y', 'loose')!.position).toEqual({ x: 40, y: 30 })
  await t.shot('diagram-arranged')
  await page.getByTestId('diagram-keep').click()
  await until(() => expect(box(t, 'y', 'loose')!.position).not.toEqual({ x: 40, y: 30 }))
  await page.getByTestId('diagram-keep').waitFor({ state: 'detached' })
  await openGallery(t)
  await open(t, 'tight')
  await page.getByTestId('diagram-original').waitFor()
  await t.shot('diagram-frames-fitted')
  await page.getByTestId('diagram-original').click()
  await page.getByTestId('diagram-original').waitFor({ state: 'detached' })
  expect(box(t, 'z', 'tight')!.data.size).toEqual({ w: 160, h: 90 })

  await openGallery(t)
  await card(t, 'old.orqen').locator('[data-card]').click()
  await canvas(t).waitFor()
  await viewOf(t)
  await drag(t, middle(0, 260), [SIZE.w / 2 + 40, 260 + SIZE.h / 2 + 120])
  await until(() => expect(fs.readdirSync(folder)).toContain('old.cosmo.json'))
  expect(fs.readdirSync(folder)).not.toContain('old.orqen.json')
  // It is the same drawing on: the next change goes into the new file.
  await page.waitForTimeout(300)
  await click(t, middle(400, 0))
  await isSelected(t, 'Orders')
  await page.keyboard.press('Delete')
  const saved = (): { nodes: { id: string }[] } => JSON.parse(fs.readFileSync(path.join(folder, 'old.cosmo.json'), 'utf8'))
  await until(() => expect(saved().nodes.map(({ id }) => id)).toEqual(['a', 'c']))
  expect(fs.readdirSync(folder)).not.toContain('old.orqen.json')

  await openGallery(t)
  await open(t, 'ideas')
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.press(`${MOD}+c`)
  await openGallery(t)
  await open(t, 'checkout')
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+v`)
  await until(() => expect(read(t, 'checkout').nodes).toHaveLength(5))
  const checkout = read(t, 'checkout')
  expect(checkout.edges).toHaveLength(3)
  expect(new Set(checkout.nodes.map(({ type }) => type))).toEqual(new Set(['participant']))
  expect(checkout.edges.map(({ data }) => data.order).sort()).toEqual([1, 2, 3])
  // In a sequence the order is the place: nothing to align, and no frames.
  const panel = page.getByRole('complementary')
  await panel.getByRole('button', { name: 'Duplicate' }).waitFor()
  expect(await panel.getByRole('button', { name: 'Put in a frame' }).count()).toBe(0)
  expect(await page.getByTestId('diagram-align-left').count()).toBe(0)
  await t.shot('diagram-pasted-kind')
  expect(t.errors).toEqual([])
})
